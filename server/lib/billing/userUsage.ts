import {
    db,
    limits,
    orgs,
    usage,
    userOrgs,
    type Transaction
} from "@server/db";
import logger from "@server/logger";
import { and, countDistinct, eq, inArray, or } from "drizzle-orm";
import { LimitId, getFeatureMeterId } from "./features";
import { noop } from "./usageService";

/**
 * Thrown inside a transaction when a change would take the billing org over
 * its user limit, so the whole transaction rolls back.
 */
export class UserLimitExceededError extends Error {
    constructor(
        public readonly billingOrgId: string,
        public readonly userCount: number,
        public readonly limit: number
    ) {
        super(
            `User limit exceeded for billing org ${billingOrgId}: ${userCount} users, limit ${limit}`
        );
        this.name = "UserLimitExceededError";
    }
}

export const USER_LIMIT_EXCEEDED_MESSAGE =
    "User limit exceeded. Please upgrade your plan.";

type BillingDomain = { billingOrgId: string; orgIds: string[] };
type BillingDomainUsers = { billingOrgId: string; count: number };

/**
 * The org's billing domain: its billing org and every org billed to it.
 * `null` when usage isn't tracked (not SaaS) or the org has no billing org.
 */
async function getBillingDomain(
    orgId: string,
    trx: Transaction | typeof db
): Promise<BillingDomain | null> {
    if (noop()) {
        return null;
    }

    const [org] = await trx
        .select({
            orgId: orgs.orgId,
            isBillingOrg: orgs.isBillingOrg,
            billingOrgId: orgs.billingOrgId
        })
        .from(orgs)
        .where(eq(orgs.orgId, orgId))
        .limit(1);

    const billingOrgId = org?.isBillingOrg ? org.orgId : org?.billingOrgId;
    if (!billingOrgId) {
        logger.warn(
            `Org ${orgId} has no billing org, its user usage is not tracked`
        );
        return null;
    }

    const domainOrgIds = await trx
        .select({ orgId: orgs.orgId })
        .from(orgs)
        .where(
            or(
                eq(orgs.orgId, billingOrgId),
                eq(orgs.billingOrgId, billingOrgId)
            )
        )
        .then((rows) => rows.map((r) => r.orgId));

    return { billingOrgId, orgIds: domainOrgIds };
}

async function countDomainUsers(
    domain: BillingDomain,
    trx: Transaction | typeof db
): Promise<number> {
    const [{ count }] = await trx
        .select({ count: countDistinct(userOrgs.userId) })
        .from(userOrgs)
        .where(inArray(userOrgs.orgId, domain.orgIds));
    return count;
}

/** The billing org's user limit, `null` when it has none. */
async function getUserLimit(
    billingOrgId: string,
    trx: Transaction | typeof db
): Promise<number | null> {
    const [limit] = await trx
        .select({ value: limits.value })
        .from(limits)
        .where(
            and(
                eq(limits.orgId, billingOrgId),
                eq(limits.featureId, LimitId.USERS)
            )
        )
        .limit(1);
    return limit?.value ?? null;
}

/**
 * Counts the distinct users across every org of the org's billing domain.
 * `null` when usage isn't tracked (not SaaS) or the org has no billing org.
 */
export async function countBillingDomainUsers(
    orgId: string,
    trx: Transaction | typeof db = db
): Promise<BillingDomainUsers | null> {
    const domain = await getBillingDomain(orgId, trx);
    if (!domain) {
        return null;
    }
    return {
        billingOrgId: domain.billingOrgId,
        count: await countDomainUsers(domain, trx)
    };
}

/**
 * Whether adding the user to the org fits in the billing domain's user limit:
 * true when they're already counted (a member of another org of the domain),
 * when there's a free seat, or when there's no limit. Writes nothing, for
 * callers that skip a user rather than fail (directory sync).
 * `assignUserToOrg` still enforces the limit itself.
 */
export async function hasUserSeat(
    orgId: string,
    userId: string,
    trx: Transaction | typeof db = db
): Promise<boolean> {
    const domain = await getBillingDomain(orgId, trx);
    if (!domain) {
        return true;
    }

    const [alreadyCounted] = await trx
        .select({ userId: userOrgs.userId })
        .from(userOrgs)
        .where(
            and(
                eq(userOrgs.userId, userId),
                inArray(userOrgs.orgId, domain.orgIds)
            )
        )
        .limit(1);
    if (alreadyCounted) {
        return true;
    }

    const limit = await getUserLimit(domain.billingOrgId, trx);
    if (limit === null) {
        return true;
    }
    return (await countDomainUsers(domain, trx)) + 1 <= limit;
}

/**
 * Recounts the distinct users across the org's billing domain and sets the
 * count on the billing org's usage, in the caller's transaction.
 *
 * With `previousCount` (the count before the change), throws
 * `UserLimitExceededError` when the change added users and the new count is
 * over the billing org's user limit, so the caller's transaction rolls back
 * and nothing is left half applied. A domain already over its limit can still
 * lose users or change roles.
 */
export async function recalculateUserUsage(
    orgId: string,
    trx: Transaction | typeof db,
    { previousCount }: { previousCount?: number } = {}
): Promise<void> {
    const domain = await countBillingDomainUsers(orgId, trx);
    if (!domain) {
        return;
    }
    const { billingOrgId, count } = domain;

    if (previousCount !== undefined && count > previousCount) {
        const limit = await getUserLimit(billingOrgId, trx);
        if (limit !== null && count > limit) {
            throw new UserLimitExceededError(billingOrgId, count, limit);
        }
    }

    const now = Math.floor(Date.now() / 1000);
    await trx
        .insert(usage)
        .values({
            usageId: `${billingOrgId}-${LimitId.USERS}`,
            featureId: LimitId.USERS,
            orgId: billingOrgId,
            meterId: getFeatureMeterId(LimitId.USERS),
            instantaneousValue: count,
            latestValue: count,
            updatedAt: now
        })
        .onConflictDoUpdate({
            target: usage.usageId,
            set: { instantaneousValue: count, updatedAt: now }
        });
}

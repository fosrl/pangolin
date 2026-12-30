import { and, eq } from "drizzle-orm";
import createHttpError, { type HttpError } from "http-errors";
import { build } from "@server/build";
import {
    db,
    domainNamespaces,
    userOrgs,
    users,
    type Transaction
} from "@server/db";
import { isSubscribed } from "#dynamic/lib/isSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import HttpCode from "@server/types/HttpCode";
import { isGrandfatheredForProvidedDomains } from "./providedDomainRules";

/** Whether the org's owner signed up before provided domains needed a plan. */
export async function isOrgGrandfatheredForProvidedDomains(
    orgId: string
): Promise<boolean> {
    const owners = await db
        .select({ dateCreated: users.dateCreated })
        .from(userOrgs)
        .innerJoin(users, eq(users.userId, userOrgs.userId))
        .where(and(eq(userOrgs.orgId, orgId), eq(userOrgs.isOwner, true)));

    return owners.some((o) => isGrandfatheredForProvidedDomains(o.dateCreated));
}

/**
 * Refuses a provided domain on a private resource, on every plan. Each one has
 * a single wildcard certificate shared by all orgs, and a private resource's
 * certificate and key are sent to the org's own site connector.
 */
export async function checkPrivateResourceDomain(
    domainId: string,
    trx: Transaction | typeof db = db
): Promise<HttpError | null> {
    const [providedDomain] = await trx
        .select({ domainId: domainNamespaces.domainId })
        .from(domainNamespaces)
        .where(eq(domainNamespaces.domainId, domainId))
        .limit(1);
    if (!providedDomain) return null;

    return createHttpError(
        HttpCode.BAD_REQUEST,
        "Provided domains can't be used on private resources. Use your own domain."
    );
}

/**
 * Refuses a provided domain when the org's plan doesn't include them. Returns
 * a 403 to pass to next(), or null when the domain may be used.
 */
export async function checkProvidedDomainAllowed(
    orgId: string,
    domainId: string,
    user?: { dateCreated: string }
): Promise<HttpError | null> {
    if (build !== "saas") return null;

    const [providedDomain] = await db
        .select({ domainId: domainNamespaces.domainId })
        .from(domainNamespaces)
        .where(eq(domainNamespaces.domainId, domainId))
        .limit(1);
    if (!providedDomain) return null;

    if (await isSubscribed(orgId, tierMatrix.domainNamespaces)) return null;
    if (isGrandfatheredForProvidedDomains(user?.dateCreated)) return null;
    if (await isOrgGrandfatheredForProvidedDomains(orgId)) return null;

    return createHttpError(
        HttpCode.FORBIDDEN,
        "Provided domains aren't included in this organization's Pangolin Cloud plan. Use your own domain for this resource, or upgrade the plan."
    );
}

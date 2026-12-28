import {
    db,
    Org,
    resourceAccessToken,
    resources,
    siteResources,
    sites,
    Transaction,
    userOrgRoles,
    userOrgs,
    userResources,
    userSiteResources,
    userSites
} from "@server/db";
import { eq, and, exists } from "drizzle-orm";
import {
    countBillingDomainUsers,
    recalculateUserUsage
} from "@server/lib/billing/userUsage";

/**
 * Adds the user to the org. Recounts the billing domain's users and throws
 * `UserLimitExceededError` when that takes it over its user limit, so the
 * caller's transaction rolls back.
 */
export async function assignUserToOrg(
    org: Org,
    values: typeof userOrgs.$inferInsert,
    roleIds: number[],
    trx: Transaction | typeof db = db
) {
    const uniqueRoleIds = [...new Set(roleIds)];
    if (uniqueRoleIds.length === 0) {
        throw new Error("assignUserToOrg requires at least one roleId");
    }

    const before = await countBillingDomainUsers(org.orgId, trx);

    const [userOrg] = await trx.insert(userOrgs).values(values).returning();
    await trx.insert(userOrgRoles).values(
        uniqueRoleIds.map((roleId) => ({
            userId: userOrg.userId,
            orgId: userOrg.orgId,
            roleId,
            manuallyAssigned: values.autoManaged !== true
        }))
    );

    if (before) {
        await recalculateUserUsage(org.orgId, trx, {
            previousCount: before.count
        });
    }
}

export async function removeUserFromOrg(
    org: Org,
    userId: string,
    trx: Transaction | typeof db = db
) {
    await trx
        .delete(userOrgRoles)
        .where(
            and(
                eq(userOrgRoles.userId, userId),
                eq(userOrgRoles.orgId, org.orgId)
            )
        );
    await trx
        .delete(userOrgs)
        .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, org.orgId)));

    await trx
        .delete(resourceAccessToken)
        .where(
            and(
                eq(resourceAccessToken.userId, userId),
                eq(resourceAccessToken.orgId, org.orgId)
            )
        );

    await trx.delete(userResources).where(
        and(
            eq(userResources.userId, userId),
            exists(
                trx
                    .select()
                    .from(resources)
                    .where(
                        and(
                            eq(resources.resourceId, userResources.resourceId),
                            eq(resources.orgId, org.orgId)
                        )
                    )
            )
        )
    );

    await trx.delete(userSiteResources).where(
        and(
            eq(userSiteResources.userId, userId),
            exists(
                trx
                    .select()
                    .from(siteResources)
                    .where(
                        and(
                            eq(
                                siteResources.siteResourceId,
                                userSiteResources.siteResourceId
                            ),
                            eq(siteResources.orgId, org.orgId)
                        )
                    )
            )
        )
    );

    await trx.delete(userSites).where(
        and(
            eq(userSites.userId, userId),
            exists(
                db
                    .select()
                    .from(sites)
                    .where(
                        and(
                            eq(sites.siteId, userSites.siteId),
                            eq(sites.orgId, org.orgId)
                        )
                    )
            )
        )
    );

    await recalculateUserUsage(org.orgId, trx);
}

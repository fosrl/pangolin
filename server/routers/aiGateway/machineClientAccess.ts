import {
    clientOrgRoles,
    clients,
    clientSiteResources,
    db,
    roleSiteResources
} from "@server/db";
import { and, eq, isNull } from "drizzle-orm";

/**
 * Whether a machine client (a client with no owning user) may use a private
 * AI gateway. Mirrors canUserAccessSiteResource: the client is granted the
 * site resource through one of its roles (clientOrgRoles, in the org that
 * owns the site resource, matched against roleSiteResources) or directly
 * (clientSiteResources).
 *
 * The client must belong to the org that owns the site resource, so a client
 * of another org on a shared exit node is refused even if its tunnel IP
 * resolves here.
 */
export async function isMachineClientGrantedSiteResource({
    clientId,
    orgId,
    siteResourceId
}: {
    clientId: number;
    orgId: string;
    siteResourceId: number;
}): Promise<boolean> {
    const [machineClient] = await db
        .select({ clientId: clients.clientId })
        .from(clients)
        .where(
            and(
                eq(clients.clientId, clientId),
                eq(clients.orgId, orgId),
                isNull(clients.userId)
            )
        )
        .limit(1);
    if (!machineClient) {
        return false;
    }

    const [roleGrant] = await db
        .select({ roleId: clientOrgRoles.roleId })
        .from(clientOrgRoles)
        .innerJoin(
            roleSiteResources,
            eq(roleSiteResources.roleId, clientOrgRoles.roleId)
        )
        .where(
            and(
                eq(clientOrgRoles.clientId, clientId),
                eq(clientOrgRoles.orgId, orgId),
                eq(roleSiteResources.siteResourceId, siteResourceId)
            )
        )
        .limit(1);
    if (roleGrant) {
        return true;
    }

    const [directGrant] = await db
        .select({ clientId: clientSiteResources.clientId })
        .from(clientSiteResources)
        .where(
            and(
                eq(clientSiteResources.clientId, clientId),
                eq(clientSiteResources.siteResourceId, siteResourceId)
            )
        )
        .limit(1);
    return directGrant !== undefined;
}

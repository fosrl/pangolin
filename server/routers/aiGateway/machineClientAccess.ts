import { clients, clientSiteResourcesAssociationsCache, db } from "@server/db";
import { and, eq, isNull } from "drizzle-orm";

/**
 * Whether a machine client (a client with no owning user) may use a private
 * AI gateway. A machine client is granted site resources through its roles or
 * directly, and rebuildClientAssociations resolves both into
 * clientSiteResourcesAssociationsCache, so a row there is the grant.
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

    const [grant] = await db
        .select({ clientId: clientSiteResourcesAssociationsCache.clientId })
        .from(clientSiteResourcesAssociationsCache)
        .where(
            and(
                eq(clientSiteResourcesAssociationsCache.clientId, clientId),
                eq(
                    clientSiteResourcesAssociationsCache.siteResourceId,
                    siteResourceId
                )
            )
        )
        .limit(1);
    return grant !== undefined;
}

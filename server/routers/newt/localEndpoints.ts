import { clients, clientSitesAssociationsCache, db, olms } from "@server/db";
import { sendToClientsBatch } from "#dynamic/routers/ws";
import { and, eq } from "drizzle-orm";

/**
 * Sends a site's new local endpoints to its connected clients. Older olms don't
 * know the message and keep the ones they got when the site was added. It carries
 * no config version: a client that misses it only tries outdated endpoints.
 */
export async function sendLocalEndpointsToClients(
    siteId: number,
    localEndpoints: string[]
): Promise<void> {
    const connected = await db
        .select({ olmId: olms.olmId })
        .from(clientSitesAssociationsCache)
        .innerJoin(
            clients,
            eq(clients.clientId, clientSitesAssociationsCache.clientId)
        )
        .innerJoin(olms, eq(olms.clientId, clients.clientId))
        .where(
            and(
                eq(clientSitesAssociationsCache.siteId, siteId),
                eq(clientSitesAssociationsCache.isJitMode, false),
                eq(clients.online, true)
            )
        );

    if (connected.length === 0) {
        return;
    }
    await sendToClientsBatch(
        connected.map(({ olmId }) => ({
            clientId: olmId,
            message: {
                type: "olm/wg/peer/local-endpoints",
                data: { siteId, localEndpoints }
            }
        }))
    );
}

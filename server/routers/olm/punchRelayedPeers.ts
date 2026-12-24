import {
    clients,
    clientSitesAssociationsCache,
    newts,
    olms,
    primaryDb,
    sites
} from "@server/db";
import { sendToClientsBatch } from "#dynamic/routers/ws";
import cache from "#dynamic/lib/cache";
import logger from "@server/logger";
import { and, eq, inArray } from "drizzle-orm";
import { buildPunchMessages, canPunch } from "./punchMessages";

// Least time between two punches of the same client and site
const PUNCH_COOLDOWN_SECONDS = 5;

/**
 * Tells both ends of relayed connections to hole punch each other at the same
 * time, so olm can find out whether a direct connection has become possible.
 * A site sends nothing towards a relayed client on its own, so without this
 * its NAT drops olm's probes. Traffic stays on the relay: olm asks to unrelay
 * once its probes get through.
 *
 * Pass a clientId with the siteIds to punch, or a siteId for all of its online
 * clients. Pairs that aren't relayed are skipped.
 */
export async function punchRelayedPeers(
    target: { clientId: number; siteIds: number[] } | { siteId: number }
): Promise<void> {
    if ("siteIds" in target && target.siteIds.length === 0) {
        return;
    }

    // Read from the primary: callers may have just written the endpoint
    const rows = await primaryDb
        .select({
            siteId: sites.siteId,
            siteEndpoint: sites.endpoint,
            newtId: newts.newtId,
            clientId: clients.clientId,
            clientPubKey: clients.pubKey,
            clientEndpoint: clientSitesAssociationsCache.endpoint,
            endpointPubKey: clientSitesAssociationsCache.publicKey,
            olmId: olms.olmId,
            isRelayed: clientSitesAssociationsCache.isRelayed,
            isJitMode: clientSitesAssociationsCache.isJitMode
        })
        .from(clientSitesAssociationsCache)
        .innerJoin(sites, eq(sites.siteId, clientSitesAssociationsCache.siteId))
        .innerJoin(newts, eq(newts.siteId, sites.siteId))
        .innerJoin(
            clients,
            eq(clients.clientId, clientSitesAssociationsCache.clientId)
        )
        .innerJoin(olms, eq(olms.clientId, clients.clientId))
        .where(
            and(
                eq(clientSitesAssociationsCache.isRelayed, true),
                "siteIds" in target
                    ? and(
                          eq(
                              clientSitesAssociationsCache.clientId,
                              target.clientId
                          ),
                          inArray(
                              clientSitesAssociationsCache.siteId,
                              target.siteIds
                          )
                      )
                    : and(
                          eq(
                              clientSitesAssociationsCache.siteId,
                              target.siteId
                          ),
                          eq(clients.online, true)
                      )
            )
        );

    const ready = (
        await Promise.all(
            rows.filter(canPunch).map(async (row) => {
                const key = `punch:${row.clientId}:${row.siteId}`;
                if (await cache.get(key)) {
                    return null;
                }
                await cache.set(key, 1, PUNCH_COOLDOWN_SECONDS);
                return row;
            })
        )
    ).filter((row) => row !== null);

    if (ready.length === 0) {
        return;
    }

    await sendToClientsBatch(buildPunchMessages(ready));
    logger.debug(`Asked ${ready.length} relayed peer pair(s) to hole punch`);
}

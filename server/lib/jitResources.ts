import {
    clientSiteResourcesAssociationsCache,
    db,
    siteNetworks,
    siteResources,
    type Transaction
} from "@server/db";
import { and, eq, inArray } from "drizzle-orm";

/**
 * For each client, the sites it reaches only through JIT private resources.
 *
 * A JIT resource's sites are left out of the client's connect message (sent
 * in JIT form, with aliases only) so the client connects to them on first
 * use. A site that any of the client's non-JIT resources also needs is
 * connected as usual. Disabled resources are ignored, like the connect
 * message ignores them.
 */
export async function getJitOnlySiteIdsByClient(
    clientIds: number[],
    trx: Transaction | typeof db = db
): Promise<Map<number, Set<number>>> {
    const result = new Map<number, Set<number>>();
    if (clientIds.length === 0) {
        return result;
    }

    const rows = await trx
        .select({
            clientId: clientSiteResourcesAssociationsCache.clientId,
            siteId: siteNetworks.siteId,
            jit: siteResources.jit
        })
        .from(clientSiteResourcesAssociationsCache)
        .innerJoin(
            siteResources,
            eq(
                clientSiteResourcesAssociationsCache.siteResourceId,
                siteResources.siteResourceId
            )
        )
        .innerJoin(
            siteNetworks,
            eq(siteResources.networkId, siteNetworks.networkId)
        )
        .where(
            and(
                inArray(
                    clientSiteResourcesAssociationsCache.clientId,
                    clientIds
                ),
                eq(siteResources.enabled, true)
            )
        );

    // per client: siteId -> true while every resource on it is JIT
    const allJit = new Map<number, Map<number, boolean>>();
    for (const row of rows) {
        let sitesForClient = allJit.get(row.clientId);
        if (!sitesForClient) {
            sitesForClient = new Map();
            allJit.set(row.clientId, sitesForClient);
        }
        sitesForClient.set(
            row.siteId,
            (sitesForClient.get(row.siteId) ?? true) && row.jit
        );
    }

    for (const [clientId, sitesForClient] of allJit) {
        const jitOnly = new Set<number>();
        for (const [siteId, onlyJit] of sitesForClient) {
            if (onlyJit) {
                jitOnly.add(siteId);
            }
        }
        result.set(clientId, jitOnly);
    }

    return result;
}

export async function getJitOnlySiteIds(
    clientId: number,
    trx: Transaction | typeof db = db
): Promise<Set<number>> {
    const byClient = await getJitOnlySiteIdsByClient([clientId], trx);
    return byClient.get(clientId) ?? new Set();
}

import {
    Client,
    db,
    ExitNode,
    exitNodes,
    Olm,
    olms,
    sites,
    clientSitesAssociationsCache,
    orgs
} from "@server/db";
import { buildSiteConfigurationForOlmClient } from "./buildConfiguration";
import { sendToClient } from "#dynamic/routers/ws";
import logger from "@server/logger";
import { count, eq, inArray } from "drizzle-orm";
import { canCompress } from "@server/lib/clientVersionChecks";
import { shouldUseJitMode } from "@server/lib/jitMode";
import { formatEndpoint } from "@server/lib/ip";
import { clientExitNodePresharedKey } from "@server/lib/presharedKeys";

export async function sendOlmSyncMessage(olm: Olm, client: Client) {
    // Get all sites data
    const sitesCountResult = await db
        .select({ count: count() })
        .from(sites)
        .innerJoin(
            clientSitesAssociationsCache,
            eq(sites.siteId, clientSitesAssociationsCache.siteId)
        )
        .where(eq(clientSitesAssociationsCache.clientId, client.clientId));

    // Extract the count value from the result array
    const sitesCount =
        sitesCountResult.length > 0 ? sitesCountResult[0].count : 0;

    // Prepare an array to store site configurations
    logger.debug(
        `[handleOlmRegisterMessage] Found ${sitesCount} sites for client ${client.clientId}`,
        { orgId: client.orgId }
    );

    const [org] = await db
        .select()
        .from(orgs)
        .where(eq(orgs.orgId, client.orgId))
        .limit(1);

    if (!org) {
        logger.warn(`Client ${client.clientId} org not found`);
        return;
    }

    // THE JIT LIMIT IS THE MAX ON THE BUSINESS TIER
    // If we have too many sites we need to drop into fully JIT mode by not
    // sending any of the sites, unless the client asked us not to.
    // olm comes from the websocket connection and was loaded before the
    // register message stored the client's JIT choice, so read it fresh.
    const [olmRow] = await db
        .select({
            jitModeDisabled: olms.jitModeDisabled,
            version: olms.version
        })
        .from(olms)
        .where(eq(olms.olmId, olm.olmId))
        .limit(1);
    const jitModeDisabled = olmRow?.jitModeDisabled ?? olm.jitModeDisabled;
    // Same for the version: the preshared keys below must be decided from
    // the stored version, like the keys given to the other end of each tunnel.
    const olmVersion = olmRow ? olmRow.version : olm.version;

    const jitMode = shouldUseJitMode(sitesCount, org, jitModeDisabled);
    if (jitMode) {
        logger.info(
            `[sendOlmSyncMessage] Too many sites (${sitesCount}), dropping into JIT mode`,
            { orgId: client.orgId }
        );
    }

    // Sync only rebuilds the olm's own config and doesn't push the client's
    // peer to the newts again (each newt keeps its own config in sync). That
    // also makes the hardcoded relay=false harmless: it only affected the
    // endpoint pushed to the newts, which put relayed sites back on direct.
    const { siteConfigurations, exitNodeAliases } =
        await buildSiteConfigurationForOlmClient(
            client,
            client.pubKey,
            false,
            jitMode,
            false, // pushPeersToNewts: see comment above, never push from sync
            olmVersion
        );

    // The exit node the client itself is assigned to (for site resources hosted
    // on it, e.g. inference), same as what's sent in the initial olm/wg/connect
    // message. This is separate from exitNodesData below, which is only the set
    // of exit nodes used for hole punching to reach site peers.
    let clientExitNode: ExitNode | null = null;
    if (client.exitNodeId) {
        [clientExitNode] = await db
            .select()
            .from(exitNodes)
            .where(eq(exitNodes.exitNodeId, client.exitNodeId))
            .limit(1);
    }

    // Get all exit nodes from sites where the client has peers
    const clientSites = await db
        .select()
        .from(clientSitesAssociationsCache)
        .innerJoin(sites, eq(sites.siteId, clientSitesAssociationsCache.siteId))
        .where(eq(clientSitesAssociationsCache.clientId, client.clientId));

    // Extract unique exit node IDs
    const exitNodeIds = Array.from(
        new Set(
            clientSites
                .map(({ sites: site }) => site.exitNodeId)
                .filter((id): id is number => id !== null)
        )
    );

    let exitNodesData: {
        publicKey: string;
        relayPort: number;
        endpoint: string;
        siteIds: number[];
    }[] = [];

    if (exitNodeIds.length > 0) {
        const allExitNodes = await db
            .select()
            .from(exitNodes)
            .where(inArray(exitNodes.exitNodeId, exitNodeIds));

        // Map exitNodeId to siteIds
        const exitNodeIdToSiteIds: Record<number, number[]> = {};
        for (const { sites: site } of clientSites) {
            if (site.exitNodeId !== null) {
                if (!exitNodeIdToSiteIds[site.exitNodeId]) {
                    exitNodeIdToSiteIds[site.exitNodeId] = [];
                }
                exitNodeIdToSiteIds[site.exitNodeId].push(site.siteId);
            }
        }

        exitNodesData = allExitNodes.map((exitNode) => {
            return {
                publicKey: exitNode.publicKey,
                relayPort: exitNode.relayPort,
                endpoint: exitNode.endpoint,
                siteIds: exitNodeIdToSiteIds[exitNode.exitNodeId] ?? []
            };
        });
    }

    logger.debug("sendOlmSyncMessage: sending sync message");

    await sendToClient(
        olm.olmId,
        {
            type: "olm/sync",
            data: {
                sites: siteConfigurations,
                exitNodes: exitNodesData, // this is for the holepunch information
                // this is for the backhaul connection to the exit node
                exitNode:
                    clientExitNode && client.exitNodeSubnet
                        ? {
                              aliases: exitNodeAliases,
                              connect: exitNodeAliases.length > 0, // we do not need to connect to the exit node if we do not have inference resources and right now all site resources on the exit node have an alias
                              endpoint: formatEndpoint(
                                  clientExitNode.endpoint,
                                  clientExitNode.listenPort
                              ),
                              publicKey: clientExitNode.publicKey,
                              serverIP: clientExitNode.address.split("/")[0],
                              tunnelIP: `${client.exitNodeSubnet.split("/")[0]}/${clientExitNode.address.split("/")[1]}`,
                              presharedKey: clientExitNodePresharedKey(
                                  {
                                      clientId: client.clientId,
                                      pubKey: client.pubKey,
                                      version: olmVersion
                                  },
                                  clientExitNode
                              )
                          }
                        : undefined
            }
        },
        {
            compress: canCompress(olm.version, "olm") // we dont increment the version here or we could get into a loop!
        }
    ).catch((error) => {
        logger.warn(`Error sending olm sync message:`, error);
    });
}

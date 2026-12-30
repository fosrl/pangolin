import { db, newts, remoteExitNodes } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { exitNodes, Newt, sites } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import { addPeer, deletePeer } from "../gerbil/peers";
import { getStalePeer } from "../gerbil/stalePeer";
import logger from "@server/logger";
import config from "@server/lib/config";
import {
    ExitNodePingResult,
    listExitNodes,
    selectBestExitNode,
    siteRequiresFixedExitNode,
    verifyExitNodeOrgAccess
} from "#dynamic/lib/exitNodes";
import {
    calculateExitNodeWeight,
    getUniqueSubnetForExitNode
} from "@server/lib/exitNodes";
import { fetchContainers } from "./dockerSocket";
import {
    buildClientConfigurationForNewtClient,
    buildTargetConfigurationForNewtClient
} from "./buildConfiguration";
import { canCompress } from "@server/lib/clientVersionChecks";
import { getNewtVersionUpdate } from "@server/lib/agentVersions";
import { NewtErrorCodes, sendNewtError } from "./error";
import {
    detectDuplicateNewt,
    pickPinnedExitNode,
    shouldWarnDuplicateNewt
} from "./duplicateNewt";
import { formatEndpoint } from "@server/lib/ip";
import {
    exitNodeScopeOf,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";

/**
 * Whether the exit node is one the site would be offered right now: online,
 * allowed for the site and not full. Uses the same list as
 * handleNewtExitNodesRequestMessage.
 */
async function isExitNodeAvailableToSite(
    exitNodeId: number,
    siteId: number,
    orgId: string
): Promise<boolean> {
    const available = await listExitNodes(
        orgId,
        true,
        false,
        siteId,
        false,
        true
    );
    const node = available.find((n) => n.exitNodeId === exitNodeId);
    // The OSS listExitNodes doesn't filter on online.
    if (!node?.online) return false;
    return (
        (await calculateExitNodeWeight(
            node.exitNodeId,
            node.maxConnections
        )) !== null
    );
}

export const handleNewtRegisterMessage: MessageHandler = async (context) => {
    const { message, client, sendToClient } = context;
    const newt = client as Newt;

    logger.debug("Handling register newt message!");

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    if (!newt.siteId) {
        logger.warn("Newt has no site!"); // TODO: Maybe we create the site here?
        return;
    }

    const siteId = newt.siteId;

    const {
        publicKey,
        pingResults,
        newtVersion,
        agent,
        agentVersion,
        backwardsCompatible,
        chainId
    } = message.data;

    // Record the reported version before any early return: newt sends it on
    // the backwards compatible register too, and the full register can stop
    // early (no exit node, no subnet), which left the dashboard showing the
    // version from an older connection.
    const versionUpdate = getNewtVersionUpdate(newt, {
        newtVersion,
        agent,
        agentVersion
    });
    if (versionUpdate) {
        await db
            .update(newts)
            .set(versionUpdate)
            .where(eq(newts.newtId, newt.newtId));
    }

    if (!publicKey) {
        logger.warn("Public key not provided");
        return;
    }

    if (backwardsCompatible) {
        logger.debug(
            "Backwards compatible mode detecting - not sending connect message and waiting for ping response."
        );
        return;
    }

    const [oldSite] = await db
        .select()
        .from(sites)
        .where(eq(sites.siteId, siteId))
        .limit(1);

    if (!oldSite) {
        logger.warn("Site not found");
        return;
    }

    // A site that requires a fixed exit node may only pick from those, and
    // any other site only falls back to one when newt reached no other node.
    // Newt pings what it was sent, which can predate either setting.
    const requireFixedExitNode = await siteRequiresFixedExitNode(oldSite);
    let candidatePingResults = pingResults as ExitNodePingResult[] | undefined;
    if (candidatePingResults?.length) {
        const fixedIds = new Set(
            (
                await db
                    .select({ exitNodeId: exitNodes.exitNodeId })
                    .from(exitNodes)
                    .where(
                        and(
                            inArray(
                                exitNodes.exitNodeId,
                                candidatePingResults.map((r) => r.exitNodeId)
                            ),
                            eq(exitNodes.type, "gerbil"),
                            eq(exitNodes.fixed, true)
                        )
                    )
            ).map((r) => r.exitNodeId)
        );
        if (requireFixedExitNode) {
            candidatePingResults = candidatePingResults.filter((r) =>
                fixedIds.has(r.exitNodeId)
            );
        } else if (fixedIds.size > 0) {
            const nonFixedPingResults = candidatePingResults.filter(
                (r) => !fixedIds.has(r.exitNodeId)
            );
            // Same test selectBestExitNode uses for a usable node.
            if (nonFixedPingResults.some((r) => !r.error && r.weight > 0)) {
                candidatePingResults = nonFixedPingResults;
            } else {
                logger.warn(
                    `Site ${siteId} reached no exit node without a fixed IP; falling back to fixed exit nodes`
                );
            }
        }
    }

    let exitNodeId: number | undefined;
    if (candidatePingResults) {
        const bestPingResult = selectBestExitNode(candidatePingResults);
        if (!bestPingResult) {
            logger.warn(
                requireFixedExitNode
                    ? `No fixed exit node found in the ping results for site ${siteId}`
                    : "No suitable exit node found based on ping results"
            );
            if (requireFixedExitNode) {
                sendNewtError(NewtErrorCodes.NO_FIXED_EXIT_NODE, newt.newtId);
            }
            return;
        }
        exitNodeId = bestPingResult.exitNodeId;
    }

    logger.debug(`Docker socket enabled: ${oldSite.dockerSocketEnabled}`);

    if (oldSite.dockerSocketEnabled) {
        logger.debug(
            "Site has docker socket enabled - requesting docker containers"
        );
        fetchContainers(newt.newtId);
    }

    // Two newts running with the same site credentials take the site from
    // each other on every register. Accept the newest one so the site stays
    // up whichever newt is left running, but keep the site where it is
    // instead of moving it between exit nodes on every swap.
    if (oldSite.pubKey && oldSite.pubKey !== publicKey) {
        const isDuplicate = await detectDuplicateNewt(
            siteId,
            oldSite.pubKey,
            publicKey
        );
        if (isDuplicate) {
            const currentExitNodeId = oldSite.exitNodeId;
            // Only looked up when the newt left the current node out of its
            // ping results, see pickPinnedExitNode.
            const currentNodeAvailable =
                !!currentExitNodeId &&
                !!exitNodeId &&
                currentExitNodeId !== exitNodeId &&
                !(pingResults as ExitNodePingResult[] | undefined)?.some(
                    (r) => r.exitNodeId === currentExitNodeId
                ) &&
                (await isExitNodeAvailableToSite(
                    currentExitNodeId,
                    siteId,
                    oldSite.orgId
                ));
            const pinnedExitNodeId = oldSite.exitNodeSubnet
                ? pickPinnedExitNode(
                      oldSite.exitNodeId,
                      exitNodeId,
                      candidatePingResults,
                      currentNodeAvailable
                  )
                : undefined;
            if (pinnedExitNodeId) {
                exitNodeId = pinnedExitNodeId;
            }

            if (await shouldWarnDuplicateNewt(siteId)) {
                logger.warn(
                    `Site ${siteId} (org ${oldSite.orgId}, newt ${newt.newtId}) has more than one newt connected with the same credentials; they keep replacing each other${pinnedExitNodeId ? `. Keeping the site on exit node ${pinnedExitNodeId}` : ""}`
                );
                sendNewtError(
                    NewtErrorCodes.DUPLICATE_SITE_CONNECTION,
                    newt.newtId
                );
            }
        }
    }

    let siteSubnet = oldSite.exitNodeSubnet;
    let exitNodeIdToQuery = oldSite.exitNodeId;
    if (
        exitNodeId &&
        (oldSite.exitNodeId !== exitNodeId || !oldSite.exitNodeSubnet)
    ) {
        // This effectively moves the exit node to the new one
        exitNodeIdToQuery = exitNodeId; // Use the provided exitNodeId if it differs from the site's exitNodeId

        const { exitNode, hasAccess } = await verifyExitNodeOrgAccess(
            exitNodeIdToQuery,
            oldSite.orgId
        );

        if (!exitNode) {
            logger.warn("Exit node not found");
            return;
        }

        if (!hasAccess) {
            logger.warn("Not authorized to use this exit node");
            return;
        }

        const { value: newSubnet, release: releaseSubnetLock } =
            await getUniqueSubnetForExitNode(exitNode);

        if (!newSubnet) {
            logger.error(
                `No available subnets found for the new exit node id ${exitNodeId} and site id ${siteId}`
            );
            sendNewtError(NewtErrorCodes.NO_AVAILABLE_SUBNET, newt.newtId);
            return;
        }

        siteSubnet = newSubnet;

        try {
            await db
                .update(sites)
                .set({
                    pubKey: publicKey,
                    exitNodeId: exitNodeId,
                    exitNodeSubnet: newSubnet
                })
                .where(eq(sites.siteId, siteId))
                .returning();
        } finally {
            // only release once the subnet is persisted so no other node can pick it
            await releaseSubnetLock();
        }

        // The site's resources are now routed by the new exit node instead
        // of the old one. If it had none, they were unrouted and every node
        // already holds their certificates.
        notifyTraefikConfigChanged(
            exitNodeScopeOf(oldSite.exitNodeId, exitNodeId),
            `site ${siteId} moved to exit node ${exitNodeId}`
        );
    } else {
        await db
            .update(sites)
            .set({
                pubKey: publicKey
            })
            .where(eq(sites.siteId, siteId))
            .returning();
    }

    if (!exitNodeIdToQuery) {
        logger.warn("No exit node ID to query");
        return;
    }

    const [exitNode] = await db
        .select()
        .from(exitNodes)
        .where(eq(exitNodes.exitNodeId, exitNodeIdToQuery))
        .limit(1);

    // Without ping results the site stays where it was, which may not be a
    // fixed node.
    if (
        requireFixedExitNode &&
        (!exitNode || exitNode.type !== "gerbil" || !exitNode.fixed)
    ) {
        logger.warn(
            `Site ${siteId} requires a fixed exit node but is on exit node ${exitNodeIdToQuery}, which is not fixed`
        );
        sendNewtError(NewtErrorCodes.NO_FIXED_EXIT_NODE, newt.newtId);
        return;
    }

    // oldSite is the row from before this register. Remove its peer when the
    // key changed or the site moved to another exit node; a newt keeps its key
    // when it moves, so the old node would otherwise keep the peer.
    const stalePeer = getStalePeer(
        { exitNodeId: oldSite.exitNodeId, pubKey: oldSite.pubKey },
        { exitNodeId: exitNodeIdToQuery, pubKey: publicKey }
    );
    if (stalePeer) {
        logger.info(
            `Site ${siteId} moved or changed key. Deleting old peer from exit node ${stalePeer.exitNodeId}...`
        );
        try {
            await deletePeer(stalePeer.exitNodeId, stalePeer.publicKey);
        } catch (error) {
            logger.error(
                `Failed to delete old peer from exit node ${stalePeer.exitNodeId}: ${error}`
            );
        }
    }

    if (!siteSubnet) {
        logger.warn("Site has no subnet");
        return;
    }

    try {
        // add the peer to the exit node
        await addPeer(exitNodeIdToQuery, {
            publicKey: publicKey,
            allowedIps: [siteSubnet],
            bandwidthLimit: oldSite.bandwidthLimit
        });
    } catch (error) {
        logger.error(`Failed to add peer to exit node: ${error}`);
    }

    // Connected clients relay through the site's exit node. They are otherwise
    // only told which one that is when newt asks for its client config, which it
    // does when its process starts, so a site that moves without restarting
    // would leave them on the old node. This sends them the peer update.
    if (oldSite.exitNodeId !== exitNodeIdToQuery && oldSite.publicKey) {
        buildClientConfigurationForNewtClient(
            {
                ...oldSite,
                exitNodeId: exitNodeIdToQuery,
                exitNodeSubnet: siteSubnet,
                pubKey: publicKey
            },
            exitNode
        ).catch((error) => {
            logger.error(
                `Failed to tell clients that site ${siteId} moved: ${error}`
            );
        });
    }

    let remoteExitNodeId: string | undefined;
    if (exitNode.type == "remoteExitNode") {
        // get the remote exit node ID associated with this exit node
        const [remoteExitNode] = await db
            .select()
            .from(remoteExitNodes)
            .where(eq(remoteExitNodes.exitNodeId, exitNode.exitNodeId))
            .limit(1);

        remoteExitNodeId = remoteExitNode?.remoteExitNodeId;
    }

    const {
        tcpTargets,
        udpTargets,
        validHealthCheckTargets,
        browserGatewayTargets,
        remoteExitNodeSubnets
    } = await buildTargetConfigurationForNewtClient(
        siteId,
        newtVersion,
        remoteExitNodeId // this is for the remote node resources
    );

    logger.debug(
        `Sending health check targets to newt ${newt.newtId}: ${JSON.stringify(validHealthCheckTargets)}`
    );

    return {
        message: {
            type: "newt/wg/connect",
            data: {
                endpoint: formatEndpoint(
                    exitNode.endpoint,
                    exitNode.listenPort
                ),
                relayPort: config.getRawConfig().gerbil.clients_start_port,
                publicKey: exitNode.publicKey,
                serverIP: exitNode.address.split("/")[0],
                tunnelIP: siteSubnet.split("/")[0],
                targets: {
                    udp: udpTargets,
                    tcp: tcpTargets
                },
                healthCheckTargets: validHealthCheckTargets,
                browserGatewayTargets: browserGatewayTargets,
                remoteExitNodeSubnets: remoteExitNodeSubnets,
                chainId: chainId
            }
        },
        options: {
            compress: canCompress(newt.version, "newt")
        },
        broadcast: false, // Send to all clients
        excludeSender: false // Include sender in broadcast
    };
};

/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import {
    db,
    exitNodes,
    exitNodeOrgs,
    resources,
    targets,
    sites,
    siteLabels,
    remoteExitNodes,
    remoteExitNodePreferenceLabels,
    targetHealthCheck,
    Transaction
} from "@server/db";
import logger from "@server/logger";
import { eq, and, or, ne, isNull, inArray } from "drizzle-orm";
import axios from "axios";
import config from "../config";
import { resourceHostCondition } from "@server/db/queries/verifySessionQueries";
import { pickResourceForHost } from "@server/lib/traefik/rule";
import { build } from "@server/build";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";

/**
 * Whether the site may only connect to fixed exit nodes (gerbil nodes whose
 * public IP never changes). SaaS only, and only while the org pays for it, so
 * a site keeps working if the org downgrades before the flag is cleared.
 */
export async function siteRequiresFixedExitNode(site: {
    orgId: string;
    requireFixedExitNode: boolean;
}): Promise<boolean> {
    if (build !== "saas" || !site.requireFixedExitNode) {
        return false;
    }
    return isLicensedOrSubscribed(
        site.orgId,
        tierMatrix[TierFeature.FixedExitNodes]
    );
}

/**
 * Checks if an exit node is actually online by making HTTP requests to its endpoint/ping
 * Makes up to 3 attempts in parallel with small delays, returns as soon as one succeeds
 */
async function checkExitNodeOnlineStatus(
    endpoint: string | undefined
): Promise<boolean> {
    if (!endpoint || endpoint == "") {
        // the endpoint can start out as a empty string
        return false;
    }

    const maxAttempts = 3;
    const timeoutMs = 5000; // 5 second timeout per request
    const delayBetweenAttempts = 100; // 100ms delay between starting each attempt

    // Create promises for all attempts with staggered delays
    const attemptPromises = Array.from(
        { length: maxAttempts },
        async (_, index) => {
            const attemptNumber = index + 1;

            // Add delay before each attempt (except the first)
            if (index > 0) {
                await new Promise((resolve) =>
                    setTimeout(resolve, delayBetweenAttempts * index)
                );
            }

            try {
                const response = await axios.get(`http://${endpoint}/ping`, {
                    timeout: timeoutMs,
                    validateStatus: (status) => status === 200
                });

                if (response.status === 200) {
                    logger.debug(
                        `Exit node ${endpoint} is online (attempt ${attemptNumber}/${maxAttempts})`
                    );
                    return { success: true, attemptNumber };
                }
                return {
                    success: false,
                    attemptNumber,
                    error: "Non-200 status"
                };
            } catch (error) {
                const errorMessage =
                    error instanceof Error ? error.message : "Unknown error";
                logger.debug(
                    `Exit node ${endpoint} ping failed (attempt ${attemptNumber}/${maxAttempts}): ${errorMessage}`
                );
                return { success: false, attemptNumber, error: errorMessage };
            }
        }
    );

    try {
        // Wait for the first successful response or all to fail
        const results = await Promise.allSettled(attemptPromises);

        // Check if any attempt succeeded
        for (const result of results) {
            if (result.status === "fulfilled" && result.value.success) {
                return true;
            }
        }

        // All attempts failed
        logger.warn(
            `Exit node ${endpoint} is offline after ${maxAttempts} parallel attempts`
        );
        return false;
    } catch (error) {
        logger.warn(
            `Unexpected error checking exit node ${endpoint}: ${error instanceof Error ? error.message : "Unknown error"}`
        );
        return false;
    }
}

export async function verifyExitNodeOrgAccess(
    exitNodeId: number,
    orgId: string
) {
    const [result] = await db
        .select({
            exitNode: exitNodes,
            exitNodeOrgId: exitNodeOrgs.exitNodeId
        })
        .from(exitNodes)
        .leftJoin(
            exitNodeOrgs,
            and(
                eq(exitNodeOrgs.exitNodeId, exitNodes.exitNodeId),
                eq(exitNodeOrgs.orgId, orgId)
            )
        )
        .where(eq(exitNodes.exitNodeId, exitNodeId));

    if (!result) {
        return { hasAccess: false, exitNode: null };
    }

    const { exitNode } = result;

    // If the exit node is type "gerbil", access is allowed
    if (exitNode.type === "gerbil") {
        return { hasAccess: true, exitNode };
    }

    // If the exit node is type "remoteExitNode", check if it has org access
    if (exitNode.type === "remoteExitNode") {
        return { hasAccess: !!result.exitNodeOrgId, exitNode };
    }

    // For any other type, deny access
    return { hasAccess: false, exitNode };
}

export async function listExitNodes(
    orgId: string,
    filterOnline = false,
    noCloud = false,
    siteId?: number,
    noRemote = false,
    // Fixed nodes are kept for sites that require one. Callers listing nodes
    // for any other site pass true to leave them out unless no other gerbil
    // node is available. Clients leave it false.
    excludeFixed = false
) {
    const allExitNodes = await db
        .select({
            exitNodeId: exitNodes.exitNodeId,
            name: exitNodes.name,
            address: exitNodes.address,
            endpoint: exitNodes.endpoint,
            publicKey: exitNodes.publicKey,
            listenPort: exitNodes.listenPort,
            relayPort: exitNodes.relayPort,
            reachableAt: exitNodes.reachableAt,
            maxConnections: exitNodes.maxConnections,
            online: exitNodes.online,
            lastPing: exitNodes.lastPing,
            type: exitNodes.type,
            orgId: exitNodeOrgs.orgId,
            region: exitNodes.region,
            fixed: exitNodes.fixed
        })
        .from(exitNodes)
        .leftJoin(
            exitNodeOrgs,
            eq(exitNodes.exitNodeId, exitNodeOrgs.exitNodeId)
        )
        .where(
            or(
                // Include all exit nodes that are NOT of type remoteExitNode
                and(
                    eq(exitNodes.type, "gerbil"),
                    or(
                        // only choose nodes that are in the same region
                        eq(
                            exitNodes.region,
                            config.getRawPrivateConfig().app.region
                        ),
                        isNull(exitNodes.region) // or for enterprise where region is not set
                    )
                ),
                // Include remoteExitNode types where the orgId matches the newt's organization
                and(
                    eq(exitNodes.type, "remoteExitNode"),
                    eq(exitNodeOrgs.orgId, orgId)
                )
            )
        );

    // Filter the nodes. If there are NO remoteExitNodes then do nothing. If there are then remove all of the non-remoteExitNodes
    if (allExitNodes.length === 0) {
        logger.warn("No exit nodes found for ping request!");
        return [];
    }

    // // Enhanced online checking: consider node offline if either DB says offline OR HTTP ping fails
    // const nodesWithRealOnlineStatus = await Promise.all(
    //     allExitNodes.map(async (node) => {
    //         // If database says it's online, verify with HTTP ping
    //         let online: boolean;
    //         if (filterOnline && node.type == "remoteExitNode") {
    //             try {
    //                 const isActuallyOnline = await checkExitNodeOnlineStatus(
    //                     node.endpoint
    //                 );

    //                 // set the item in the database if it is offline
    //                 if (isActuallyOnline != node.online) {
    //                     await trx
    //                         .update(exitNodes)
    //                         .set({ online: isActuallyOnline })
    //                         .where(eq(exitNodes.exitNodeId, node.exitNodeId));
    //                 }
    //                 online = isActuallyOnline;
    //             } catch (error) {
    //                 logger.warn(
    //                     `Failed to check online status for exit node ${node.name} (${node.endpoint}): ${error instanceof Error ? error.message : "Unknown error"}`
    //                 );
    //                 online = false;
    //             }
    //         } else {
    //             online = node.online;
    //         }

    //         return {
    //             ...node,
    //             online
    //         };
    //     })
    // );

    if (siteId !== undefined) {
        const [site] = await db
            .select({
                orgId: sites.orgId,
                requireFixedExitNode: sites.requireFixedExitNode
            })
            .from(sites)
            .where(eq(sites.siteId, siteId))
            .limit(1);

        // The site must connect to a fixed node, so remote nodes and the
        // site's noCloud preference don't apply. If none is online the site
        // gets an empty list and stays down rather than using another node.
        if (site && (await siteRequiresFixedExitNode(site))) {
            const fixedExitNodes = allExitNodes.filter(
                (node) =>
                    node.type === "gerbil" &&
                    node.fixed &&
                    (!filterOnline || node.online)
            );
            if (fixedExitNodes.length === 0) {
                logger.warn(
                    `Site ${siteId} requires a fixed exit node but none is available`
                );
            }
            return fixedExitNodes;
        }
    }

    let remoteExitNodesList = allExitNodes.filter(
        (node) =>
            node.type === "remoteExitNode" &&
            !noRemote &&
            (!filterOnline || node.online)
    );
    let gerbilExitNodes = allExitNodes.filter(
        (node) =>
            node.type === "gerbil" && (!filterOnline || node.online) && !noCloud
    );
    if (excludeFixed) {
        const nonFixedExitNodes = gerbilExitNodes.filter((node) => !node.fixed);
        if (nonFixedExitNodes.length > 0) {
            gerbilExitNodes = nonFixedExitNodes;
        } else if (gerbilExitNodes.length > 0) {
            logger.warn(
                `No exit node without a fixed IP is available${siteId !== undefined ? ` for site ${siteId}` : ""}; falling back to fixed exit nodes`
            );
        }
    }

    // Apply label-based filtering to remote exit nodes if siteId is provided
    if (siteId !== undefined && remoteExitNodesList.length > 0) {
        // Get the site's labels
        const siteLabelRows = await db
            .select({ labelId: siteLabels.labelId })
            .from(siteLabels)
            .where(eq(siteLabels.siteId, siteId));
        const siteLabelIds = new Set(siteLabelRows.map((r) => r.labelId));

        // Get the remoteExitNode records for these exit nodes so we have the remoteExitNodeId
        const exitNodeIds = remoteExitNodesList.map((n) => n.exitNodeId);
        const remoteNodeRows = await db
            .select({
                exitNodeId: remoteExitNodes.exitNodeId,
                remoteExitNodeId: remoteExitNodes.remoteExitNodeId
            })
            .from(remoteExitNodes)
            .where(inArray(remoteExitNodes.exitNodeId, exitNodeIds));

        const exitNodeIdToRemoteId = new Map(
            remoteNodeRows
                .filter((r) => r.exitNodeId !== null)
                .map((r) => [r.exitNodeId!, r.remoteExitNodeId])
        );

        // Get preference labels for all remote exit nodes
        const remoteExitNodeIds = remoteNodeRows.map((r) => r.remoteExitNodeId);
        const prefLabelRows =
            remoteExitNodeIds.length > 0
                ? await db
                      .select({
                          remoteExitNodeId:
                              remoteExitNodePreferenceLabels.remoteExitNodeId,
                          labelId: remoteExitNodePreferenceLabels.labelId
                      })
                      .from(remoteExitNodePreferenceLabels)
                      .where(
                          inArray(
                              remoteExitNodePreferenceLabels.remoteExitNodeId,
                              remoteExitNodeIds
                          )
                      )
                : [];

        // Build a map of remoteExitNodeId -> Set of labelIds
        const prefLabelsMap = new Map<string, Set<number>>();
        for (const row of prefLabelRows) {
            if (!prefLabelsMap.has(row.remoteExitNodeId)) {
                prefLabelsMap.set(row.remoteExitNodeId, new Set());
            }
            prefLabelsMap.get(row.remoteExitNodeId)!.add(row.labelId);
        }

        // Filter: include node if it has no preference labels, or if site shares at least one label
        const filtered = remoteExitNodesList.filter((node) => {
            const remoteId = exitNodeIdToRemoteId.get(node.exitNodeId);
            if (!remoteId) return true; // no remoteExitNode record, don't filter
            const prefLabels = prefLabelsMap.get(remoteId);
            if (!prefLabels || prefLabels.size === 0) return true; // no preference labels, include
            // include only if site has at least one matching label
            for (const labelId of siteLabelIds) {
                if (prefLabels.has(labelId)) return true;
            }
            return false;
        });

        // Only apply the filtered list if at least one remote node remains;
        // otherwise fall through to the gerbil fallback below
        if (filtered.length > 0 || remoteExitNodesList.length === 0) {
            remoteExitNodesList = filtered;
        }
    }

    // THIS PROVIDES THE FALL
    const exitNodesList =
        remoteExitNodesList.length > 0 ? remoteExitNodesList : gerbilExitNodes;

    return exitNodesList;
}

// Like listExitNodes, but gerbil nodes are not restricted to this server's
// region, so a caller that prefers same-region nodes (e.g. the DNS server)
// can still fall back to another region when this one has none online.
export async function listExitNodesAcrossRegions(
    orgId: string,
    filterOnline = false
) {
    const allExitNodes = await db
        .select({
            exitNodeId: exitNodes.exitNodeId,
            endpoint: exitNodes.endpoint,
            online: exitNodes.online,
            type: exitNodes.type,
            region: exitNodes.region
        })
        .from(exitNodes)
        .leftJoin(
            exitNodeOrgs,
            eq(exitNodes.exitNodeId, exitNodeOrgs.exitNodeId)
        )
        .where(
            or(
                eq(exitNodes.type, "gerbil"),
                and(
                    eq(exitNodes.type, "remoteExitNode"),
                    eq(exitNodeOrgs.orgId, orgId)
                )
            )
        );

    const onlineNodes = allExitNodes.filter(
        (node) => !filterOnline || node.online
    );
    const remoteExitNodesList = onlineNodes.filter(
        (node) => node.type === "remoteExitNode"
    );
    const gerbilExitNodes = onlineNodes.filter(
        (node) => node.type === "gerbil"
    );

    // An org's own remote exit nodes take precedence over the cloud ones
    return remoteExitNodesList.length > 0
        ? remoteExitNodesList
        : gerbilExitNodes;
}

export type ExitNodePingResult = {
    exitNodeId: number;
    latencyMs: number;
    weight: number;
    error?: string;
    exitNodeName: string;
    endpoint: string;
    wasPreviouslyConnected: boolean;
};

/**
 * Selects the most suitable exit node from a list of ping results.
 *
 * The selection algorithm follows these steps:
 *
 * 1. **Filter Invalid Nodes**: Excludes nodes with errors or zero weight.
 *
 * 2. **Sort by Latency**: Sorts valid nodes in ascending order of latency.
 *
 * 3. **Preferred Selection**:
 *    - If the lowest-latency node has sufficient capacity (≥10% weight),
 *      check if a previously connected node is also acceptable.
 *    - The previously connected node is preferred if its latency is within
 *      30ms or 15% of the best node’s latency.
 *
 * 4. **Fallback to Next Best**:
 *    - If the lowest-latency node is under capacity, find the next node
 *      with acceptable capacity.
 *
 * 5. **Final Fallback**:
 *    - If no nodes meet the capacity threshold, fall back to the node
 *      with the highest weight (i.e., most available capacity).
 *
 */
export function selectBestExitNode(
    pingResults: ExitNodePingResult[]
): ExitNodePingResult | null {
    const MIN_CAPACITY_THRESHOLD = 0.1;
    const LATENCY_TOLERANCE_MS = 30;
    const LATENCY_TOLERANCE_PERCENT = 0.15;

    // Filter out invalid nodes
    const validNodes = pingResults.filter((n) => !n.error && n.weight > 0);

    if (validNodes.length === 0) {
        logger.debug("No valid exit nodes available");
        return null;
    }

    // Sort by latency (ascending)
    const sortedNodes = validNodes
        .slice()
        .sort((a, b) => a.latencyMs - b.latencyMs);
    const lowestLatencyNode = sortedNodes[0];

    logger.debug(
        `Lowest latency node: ${lowestLatencyNode.exitNodeName} (${lowestLatencyNode.latencyMs} ms, weight=${lowestLatencyNode.weight.toFixed(2)})`
    );

    // If lowest latency node has enough capacity, check if previously connected node is acceptable
    if (lowestLatencyNode.weight >= MIN_CAPACITY_THRESHOLD) {
        const previouslyConnectedNode = sortedNodes.find(
            (n) =>
                n.wasPreviouslyConnected && n.weight >= MIN_CAPACITY_THRESHOLD
        );

        if (previouslyConnectedNode) {
            const latencyDiff =
                previouslyConnectedNode.latencyMs - lowestLatencyNode.latencyMs;
            const percentDiff = latencyDiff / lowestLatencyNode.latencyMs;

            if (
                latencyDiff <= LATENCY_TOLERANCE_MS ||
                percentDiff <= LATENCY_TOLERANCE_PERCENT
            ) {
                logger.info(
                    `Sticking with previously connected node: ${previouslyConnectedNode.exitNodeName} ` +
                        `(${previouslyConnectedNode.latencyMs} ms), latency diff = ${latencyDiff.toFixed(1)}ms ` +
                        `/ ${(percentDiff * 100).toFixed(1)}%.`
                );
                return previouslyConnectedNode;
            }
        }

        return lowestLatencyNode;
    }

    // Otherwise, find the next node (after the lowest) that has enough capacity
    for (let i = 1; i < sortedNodes.length; i++) {
        const node = sortedNodes[i];
        if (node.weight >= MIN_CAPACITY_THRESHOLD) {
            logger.info(
                `Lowest latency node under capacity. Using next best: ${node.exitNodeName} ` +
                    `(${node.latencyMs} ms, weight=${node.weight.toFixed(2)})`
            );
            return node;
        }
    }

    // Fallback: pick the highest weight node
    const fallbackNode = validNodes.reduce((a, b) =>
        a.weight > b.weight ? a : b
    );
    logger.warn(
        `No nodes with ≥10% weight. Falling back to highest capacity node: ${fallbackNode.exitNodeName}`
    );
    return fallbackNode;
}

export async function checkExitNodeOrg(
    exitNodeId: number,
    orgId: string,
    trx: Transaction | typeof db = db
) {
    const [exitNodeOrg] = await trx
        .select()
        .from(exitNodeOrgs)
        .where(
            and(
                eq(exitNodeOrgs.exitNodeId, exitNodeId),
                eq(exitNodeOrgs.orgId, orgId)
            )
        )
        .limit(1);

    if (!exitNodeOrg) {
        return true;
    }

    return false;
}

export async function resolveExitNodes(hostname: string, publicKey: string) {
    const rows = await db
        .select({
            resourceId: resources.resourceId,
            fullDomain: resources.fullDomain,
            endpoint: exitNodes.endpoint,
            publicKey: exitNodes.publicKey,
            orgId: resources.orgId
        })
        .from(resources)
        .innerJoin(targets, eq(resources.resourceId, targets.resourceId))
        .leftJoin(
            targetHealthCheck,
            eq(targetHealthCheck.targetId, targets.targetId)
        )
        .innerJoin(sites, eq(targets.siteId, sites.siteId))
        .innerJoin(exitNodes, eq(sites.exitNodeId, exitNodes.exitNodeId))
        .where(
            and(
                resourceHostCondition(hostname),
                ne(targetHealthCheck.hcHealth, "unhealthy")
            )
        );

    // a wildcard and an exact resource can both match.
    // use the one traefik would route to. This must be decided across all
    // exit nodes before excluding the asking node: otherwise a more specific
    // resource on the asking node is hidden, and a wildcard on another node
    // gets picked instead (and two nodes serving the same wildcard bounce the
    // connection back and forth).
    const picked = pickResourceForHost(rows, hostname, (r) => r.fullDomain);
    if (!picked) {
        return [];
    }

    // All rows with the winning fullDomain have the same Traefik priority,
    // including duplicate domains across resources/orgs.
    const pickedRows = rows.filter((r) => r.fullDomain === picked.fullDomain);
    if (pickedRows.some((r) => r.publicKey === publicKey)) {
        // The asking node serves the winning domain, so route locally
        // instead of sending the connection to another node.
        return [];
    }

    return pickedRows.map(({ endpoint, publicKey, orgId }) => ({
        endpoint,
        publicKey,
        orgId
    }));
}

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

// Kept free of config/db imports so it can be unit tested on its own.

import {
    regionalCandidates,
    selectDeterministicExitNode
} from "#private/lib/exitNodes/regionalExitNode";

/** What the DNS server looks at to answer for a parked resource's name. */
export type ParkedResourceDns = {
    fullDomain: string;
    /**
     * The sites of all the resource's targets, enabled or not. DNS answers
     * with the online exit nodes among them, so a parked resource with a
     * disabled target on a connected site resolves to that site's node.
     */
    sites: {
        type: string | null;
        exitNodeId: number | null;
        exitNodeOnline: boolean | null;
        exitNodeHasEndpoint: boolean;
    }[];
    /** DNS prefers the org's own online remote exit nodes over the cloud. */
    orgHasOnlineRemoteExitNode: boolean;
};

export type CloudExitNode = {
    exitNodeId: number;
    region: string | null;
    online: boolean;
};

/** Every node loads the certificate. */
export const ALL_NODES = "all" as const;

/**
 * The cloud exit nodes that should load a parked resource's certificate:
 * the ones the DNS servers answer with for its name
 * (AuthoritativeDNSServer.getResourceRecordsByFullDomain), one per region
 * for a name that has no exit node of its own. Every other node leaves the
 * certificate out, which keeps the number each node parses and holds down.
 *
 * `regions` are the regions that run a DNS server; each picks among the
 * online nodes in its own region, or among all online nodes when it has
 * none.
 */
export function exitNodesForParkedResource(
    resource: ParkedResourceDns,
    cloudNodes: CloudExitNode[],
    regions: string[]
): number[] | typeof ALL_NODES {
    const answered = resource.sites.filter(
        (s) =>
            s.exitNodeId !== null &&
            s.exitNodeHasEndpoint &&
            s.exitNodeOnline === true
    );
    if (answered.length > 0) {
        return [...new Set(answered.map((s) => s.exitNodeId!))];
    }

    // DNS serves no records when every site is local
    const withSite = resource.sites.filter((s) => s.type !== null);
    if (withSite.length > 0 && withSite.every((s) => s.type === "local")) {
        return [];
    }

    // DNS sends the org's names to its own remote exit nodes
    if (resource.orgHasOnlineRemoteExitNode) {
        return [];
    }

    const online = cloudNodes.filter((n) => n.online);
    if (online.length === 0) {
        return [];
    }

    // Each subdomain of a wildcard hashes to its own node, so any node in a
    // region can be asked for it.
    if (resource.fullDomain.startsWith("*.")) {
        return ALL_NODES;
    }

    const name = resource.fullDomain.toLowerCase();
    const picked = new Set<number>();
    for (const region of regions) {
        picked.add(
            selectDeterministicExitNode(
                name,
                regionalCandidates(online, region)
            ).exitNodeId
        );
    }
    return [...picked];
}

/** A parked domain and the exit nodes that load its certificate. */
export type ParkedCertPlacement = {
    domain: string;
    exitNodeIds: number[] | typeof ALL_NODES;
};

/** The parked domains whose certificate `exitNodeId` loads. */
export function parkedDomainsForExitNode(
    placements: ParkedCertPlacement[],
    exitNodeId: number | null | undefined
): Set<string> {
    const domains = new Set<string>();
    for (const p of placements) {
        // a node that doesn't know its own id yet loads them all
        if (
            exitNodeId == null ||
            p.exitNodeIds === ALL_NODES ||
            p.exitNodeIds.includes(exitNodeId)
        ) {
            domains.add(p.domain);
        }
    }
    return domains;
}

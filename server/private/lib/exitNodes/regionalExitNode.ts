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

// How the DNS server picks one exit node for a name that no exit node
// routes. Shared with the parked certificate placement
// (#private/lib/traefik/parkedCertPlacement), which has to put each
// certificate on exactly the node DNS answers with. Kept free of config/db
// imports so both can use it and it can be unit tested on its own.

import { createHash } from "crypto";

/**
 * The nodes a DNS server in `region` chooses from: those in its own region,
 * or every node when its region has none.
 */
export function regionalCandidates<T extends { region: string | null }>(
    nodes: T[],
    region: string | null | undefined
): T[] {
    const inRegion = region ? nodes.filter((n) => n.region === region) : [];
    return inRegion.length > 0 ? inRegion : nodes;
}

/**
 * Picks a node for `name` by hashing it, so repeated queries for the same
 * name keep resolving to the same node across cache misses and across
 * independently caching DNS server processes. `name` is the queried name,
 * lowercase and without the trailing dot.
 */
export function selectDeterministicExitNode<T extends { exitNodeId: number }>(
    name: string,
    nodes: T[]
): T {
    // Sort by id so the hash-to-index mapping doesn't depend on the order
    // rows happen to come back from the database.
    const sorted = [...nodes].sort((a, b) => a.exitNodeId - b.exitNodeId);
    const hash = createHash("sha1").update(name).digest();
    const index = hash.readUInt32BE(0) % sorted.length;
    return sorted[index];
}

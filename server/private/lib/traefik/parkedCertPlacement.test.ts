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

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    ALL_NODES,
    exitNodesForParkedResource,
    parkedDomainsForExitNode,
    type CloudExitNode,
    type ParkedResourceDns
} from "./parkedCertPlacement";
import {
    regionalCandidates,
    selectDeterministicExitNode
} from "#private/lib/exitNodes/regionalExitNode";

const nodes: CloudExitNode[] = [
    { exitNodeId: 1, region: "us-east", online: true },
    { exitNodeId: 5, region: "us-east", online: true },
    { exitNodeId: 4, region: "us-west", online: true },
    { exitNodeId: 6, region: "us-west", online: true },
    { exitNodeId: 263, region: "eu-central", online: true },
    { exitNodeId: 264, region: "eu-central", online: true }
];
const regions = ["us-east", "us-west", "eu-central"];

function parked(
    fullDomain: string,
    extra: Partial<ParkedResourceDns> = {}
): ParkedResourceDns {
    return {
        fullDomain,
        sites: [],
        orgHasOnlineRemoteExitNode: false,
        ...extra
    };
}

test("a parked name goes on the node each region's DNS picks for it", () => {
    const name = "app.example.com";
    const expected = regions.map(
        (r) =>
            selectDeterministicExitNode(name, regionalCandidates(nodes, r))
                .exitNodeId
    );
    assert.deepEqual(
        exitNodesForParkedResource(parked(name), nodes, regions),
        expected
    );
});

test("the pick matches DNS answers seen in production", () => {
    // ns3 (eu-central) answered mercury, ns1 (us-east) earth and ns2
    // (us-west) pluto for this name, with these nodes online
    const prod: CloudExitNode[] = [
        [1, "us-east"],
        [4, "us-west"],
        [5, "us-east"],
        [6, "us-west"],
        [263, "eu-central"],
        [264, "eu-central"],
        [2874, "eu-central"],
        [3498, "us-east"],
        [3499, "us-west"],
        [3935, "us-east"]
    ].map(([exitNodeId, region]) => ({
        exitNodeId: exitNodeId as number,
        region: region as string,
        online: true
    }));
    assert.deepEqual(
        exitNodesForParkedResource(parked("ola.tunneled.to"), prod, [
            "eu-central",
            "us-east",
            "us-west"
        ]),
        [2874, 1, 3499]
    );
});

test("names are hashed lowercase, as DNS queries are", () => {
    assert.deepEqual(
        exitNodesForParkedResource(parked("App.Example.com"), nodes, regions),
        exitNodesForParkedResource(parked("app.example.com"), nodes, regions)
    );
});

test("offline nodes are skipped, and a region with none picks from all", () => {
    const eastDown = nodes.map((n) =>
        n.region === "us-east" ? { ...n, online: false } : n
    );
    const result = exitNodesForParkedResource(
        parked("app.example.com"),
        eastDown,
        regions
    );
    assert.ok(result !== ALL_NODES);
    for (const id of result) {
        assert.ok(id !== 1 && id !== 5);
    }
});

test("splits names evenly across a region's nodes", () => {
    const counts = new Map<number, number>();
    for (let i = 0; i < 3000; i++) {
        const result = exitNodesForParkedResource(
            parked(`host${i}.example.com`),
            nodes,
            ["us-east"]
        );
        assert.ok(result !== ALL_NODES);
        counts.set(result[0], (counts.get(result[0]) ?? 0) + 1);
    }
    assert.deepEqual([...counts.keys()].sort(), [1, 5]);
    for (const count of counts.values()) {
        assert.ok(count > 1300 && count < 1700, `uneven split: ${count}`);
    }
});

test("a name whose site's exit node is online goes on that node only", () => {
    const resource = parked("app.example.com", {
        sites: [
            {
                type: "newt",
                exitNodeId: 6,
                exitNodeOnline: true,
                exitNodeHasEndpoint: true
            },
            {
                type: "newt",
                exitNodeId: 1,
                exitNodeOnline: false,
                exitNodeHasEndpoint: true
            }
        ]
    });
    assert.deepEqual(exitNodesForParkedResource(resource, nodes, regions), [6]);
});

test("no node loads a name DNS sends elsewhere or doesn't answer", () => {
    assert.deepEqual(
        exitNodesForParkedResource(
            parked("app.example.com", { orgHasOnlineRemoteExitNode: true }),
            nodes,
            regions
        ),
        []
    );
    const localOnly = parked("app.example.com", {
        sites: [
            {
                type: "local",
                exitNodeId: null,
                exitNodeOnline: null,
                exitNodeHasEndpoint: false
            }
        ]
    });
    assert.deepEqual(exitNodesForParkedResource(localOnly, nodes, regions), []);
    assert.deepEqual(
        exitNodesForParkedResource(
            parked("app.example.com"),
            nodes.map((n) => ({ ...n, online: false })),
            regions
        ),
        []
    );
});

test("a wildcard resource goes on every node", () => {
    assert.equal(
        exitNodesForParkedResource(parked("*.example.com"), nodes, regions),
        ALL_NODES
    );
});

test("a node loads only the parked domains placed on it", () => {
    const placements = [
        { domain: "a.example.com", exitNodeIds: [1, 4] },
        { domain: "b.example.com", exitNodeIds: [5] },
        { domain: "*.example.net", exitNodeIds: ALL_NODES }
    ];
    assert.deepEqual(
        [...parkedDomainsForExitNode(placements, 1)],
        ["a.example.com", "*.example.net"]
    );
    assert.deepEqual(
        [...parkedDomainsForExitNode(placements, 5)],
        ["b.example.com", "*.example.net"]
    );
    // a node that doesn't know its id yet loads them all
    assert.equal(parkedDomainsForExitNode(placements, null).size, 3);
});

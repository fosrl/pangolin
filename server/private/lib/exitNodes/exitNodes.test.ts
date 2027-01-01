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

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    exitNodes,
    resources,
    sites,
    targetHealthCheck,
    targets
} from "@server/db";
import { inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { resolveExitNodes } from "./exitNodes";

let orgId: string;
const exitNodeIds: number[] = [];
const keys = {
    a: testId("exit-node-key"),
    b: testId("exit-node-key"),
    caller: testId("exit-node-key")
};
const endpoints = { a: `${testId("a")}:51820`, b: `${testId("b")}:51820` };
const base = `${testId("apps")}.invalid`;
const sharedBase = `${testId("shared")}.invalid`;
const baseDomain = `${testId("basedomain")}.invalid`;

async function addResource(
    siteId: number,
    fullDomain: string,
    matchBaseDomain = false
) {
    const wildcard = fullDomain.startsWith("*.");
    const [{ resourceId }] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("res"),
            name: fullDomain,
            fullDomain,
            wildcard,
            matchBaseDomain
        })
        .returning({ resourceId: resources.resourceId });
    const [{ targetId }] = await db
        .insert(targets)
        .values({ resourceId, siteId, ip: "127.0.0.1", port: 80 })
        .returning({ targetId: targets.targetId });
    // createTarget always adds a health check row.
    await db
        .insert(targetHealthCheck)
        .values({ orgId, targetId, siteId, name: fullDomain });
}

before(async () => {
    orgId = await createTestOrg();

    const siteIds: Record<string, number> = {};
    for (const node of ["a", "b"] as const) {
        const [{ exitNodeId }] = await db
            .insert(exitNodes)
            .values({
                name: testId("exit-node"),
                address: "10.0.0.1",
                endpoint: endpoints[node],
                publicKey: keys[node],
                listenPort: 51820
            })
            .returning({ exitNodeId: exitNodes.exitNodeId });
        exitNodeIds.push(exitNodeId);

        const [{ siteId }] = await db
            .insert(sites)
            .values({
                orgId,
                niceId: testId("site"),
                name: node,
                exitNodeId,
                type: "newt"
            })
            .returning({ siteId: sites.siteId });
        siteIds[node] = siteId;
    }

    await addResource(siteIds.a, base);
    await addResource(siteIds.a, `*.${base}`);
    await addResource(siteIds.b, `exact.${base}`);
    // Same wildcard on two nodes (would bounce without the fix).
    await addResource(siteIds.a, `*.${sharedBase}`);
    await addResource(siteIds.b, `*.${sharedBase}`);
    // Wildcard that also matches its base domain.
    await addResource(siteIds.b, `*.${baseDomain}`, true);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeIds.length) {
        await db
            .delete(exitNodes)
            .where(inArray(exitNodes.exitNodeId, exitNodeIds));
    }
});

const resolve = async (hostname: string, publicKey = keys.caller) =>
    (await resolveExitNodes(hostname, publicKey)).map((r) => r.endpoint);

test("an exact resource resolves to its site's exit node", async () => {
    assert.deepEqual(await resolve(base), [endpoints.a]);
});

test("a subdomain of a wildcard resource resolves to its site's exit node", async () => {
    assert.deepEqual(await resolve(`foo.${base}`), [endpoints.a]);
});

test("an exact resource beats a wildcard that also matches", async () => {
    assert.deepEqual(await resolve(`exact.${base}`), [endpoints.b]);
});

test("the asking exit node is left out", async () => {
    assert.deepEqual(await resolve(`foo.${base}`, keys.a), []);
});

test("an exact resource on the asking node beats a wildcard on another node", async () => {
    // Node b serves exact.<base>, node a serves *.<base>. When b asks,
    // it must route locally instead of bouncing to a's wildcard.
    assert.deepEqual(await resolve(`exact.${base}`, keys.b), []);
});

test("a wildcard shared by two nodes does not bounce back to the asking node", async () => {
    assert.deepEqual(await resolve(`foo.${sharedBase}`, keys.a), []);
    assert.deepEqual(await resolve(`foo.${sharedBase}`, keys.b), []);
    // A third node can still reach either node serving the wildcard.
    const shared = await resolve(`foo.${sharedBase}`, keys.caller);
    assert.equal(shared.length, 2);
    assert.ok(shared.includes(endpoints.a));
    assert.ok(shared.includes(endpoints.b));
});

test("a wildcard that matches its base domain routes locally when the asking node serves it", async () => {
    assert.deepEqual(await resolve(baseDomain, keys.b), []);
    assert.deepEqual(await resolve(baseDomain, keys.caller), [endpoints.b]);
});

test("a host no resource serves resolves to nothing", async () => {
    assert.deepEqual(await resolve(`foo.${testId("other")}.invalid`), []);
});

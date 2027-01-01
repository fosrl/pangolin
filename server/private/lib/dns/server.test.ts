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
import { inArray } from "drizzle-orm";
import {
    db,
    exitNodeOrgs,
    exitNodes,
    resources,
    sites,
    targets
} from "@server/db";
import { privateConfig } from "#private/lib/config";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { AuthoritativeDNSServer } from "./server";

const REMOTE_IP = "192.0.2.10";
const CLOUD_IP = "192.0.2.20";

const base = `${testId("dns")}.invalid`.toLowerCase();
const exitNodeIds: number[] = [];
let orgId: string;

// The DNS server prefers nodes in its own region, so giving the test node a
// region of its own keeps other nodes in the dev database out of the answers
const appConfig = privateConfig.getRawPrivateConfig().app;
const originalRegion = appConfig.region;
const region = testId("region");

async function addExitNode(type: "gerbil" | "remoteExitNode", ip: string) {
    const [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "10.0.0.1/24",
            endpoint: ip,
            publicKey: testId("key"),
            listenPort: 51820,
            online: true,
            type,
            region: type === "gerbil" ? region : null
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });
    exitNodeIds.push(exitNodeId);
    return exitNodeId;
}

async function addResource(
    fullDomain: string,
    mode: "http" | "inference",
    enabled = true
) {
    const [{ resourceId }] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("res"),
            name: fullDomain,
            fullDomain,
            wildcard: fullDomain.startsWith("*."),
            mode,
            enabled
        })
        .returning({ resourceId: resources.resourceId });
    return resourceId;
}

before(async () => {
    appConfig.region = region;
    orgId = await createTestOrg();

    await addExitNode("gerbil", CLOUD_IP);
    const remoteId = await addExitNode("remoteExitNode", REMOTE_IP);
    await db.insert(exitNodeOrgs).values({ exitNodeId: remoteId, orgId });

    const [{ siteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "site",
            exitNodeId: remoteId,
            type: "newt"
        })
        .returning({ siteId: sites.siteId });

    await addResource(`ai.${base}`, "inference");
    await addResource(`off.${base}`, "inference", false);
    await addResource(`app.${base}`, "http");

    const wildcardId = await addResource(`*.wild.${base}`, "http");
    await db
        .insert(targets)
        .values({ resourceId: wildcardId, siteId, ip: "127.0.0.1", port: 80 });
    await addResource(`ai.wild.${base}`, "inference");
});

after(async () => {
    appConfig.region = originalRegion;
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeIds.length) {
        await db
            .delete(exitNodes)
            .where(inArray(exitNodes.exitNodeId, exitNodeIds));
    }
});

// Never started, so it opens no port and loads no domains
const server = new AuthoritativeDNSServer(0, { requireLicense: false });

async function resolveA(name: string): Promise<string[]> {
    const records = await server["getResourceRecordsByFullDomain"](
        name,
        "A",
        base
    );
    return records.map((record) => record.value);
}

test("an AI gateway resource never resolves to a remote exit node", async () => {
    assert.deepEqual(await resolveA(`ai.${base}`), [CLOUD_IP]);
});

test("an AI gateway resource wins over a wildcard resource on a remote exit node", async () => {
    assert.deepEqual(await resolveA(`ai.wild.${base}`), [CLOUD_IP]);
    assert.deepEqual(await resolveA(`other.wild.${base}`), [REMOTE_IP]);
});

test("a disabled AI gateway resource gets no records", async () => {
    assert.deepEqual(await resolveA(`off.${base}`), []);
});

test("other resources without a site still prefer the org's remote exit node", async () => {
    assert.deepEqual(await resolveA(`app.${base}`), [REMOTE_IP]);
});

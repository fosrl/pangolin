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

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import {
    db,
    domains,
    exitNodes,
    orgDomains,
    resources,
    siteResources
} from "@server/db";
import config from "@server/lib/config";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getTraefikConfig } from "./getTraefikConfig";

const orgId = await createTestOrg();
const domainId = testId("domain");
const fullDomain = `${testId("ai")}.example.com`.toLowerCase();

await db.insert(domains).values({
    domainId,
    baseDomain: "example.com",
    type: "wildcard",
    verified: true
});
await db.insert(orgDomains).values({ orgId, domainId });
const [resource] = await db
    .insert(resources)
    .values({
        orgId,
        niceId: testId("resource"),
        resourceGuid: testId("guid"),
        name: "ai",
        mode: "inference",
        domainId,
        fullDomain,
        ssl: false,
        enabled: true
    })
    .returning();

const [exitNode] = await db
    .insert(exitNodes)
    .values({
        name: testId("exitnode"),
        address: "100.89.0.1/24",
        endpoint: "exit.example.com",
        publicKey: testId("key"),
        listenPort: 51820
    })
    .returning();

const siteFullDomain = `${testId("private-ai")}.example.com`.toLowerCase();
const [siteResource] = await db
    .insert(siteResources)
    .values({
        orgId,
        niceId: testId("siteresource"),
        name: "private ai",
        mode: "inference",
        domainId,
        fullDomain: siteFullDomain,
        ssl: false,
        enabled: true
    })
    .returning();

// The dev config may set an override; these tests are about not having one
const server = config.getRawConfig().server;
const override = server.ai_gateway_override;
server.ai_gateway_override = undefined;

after(async () => {
    server.ai_gateway_override = override;
    await db
        .delete(siteResources)
        .where(eq(siteResources.siteResourceId, siteResource.siteResourceId));
    await db
        .delete(exitNodes)
        .where(eq(exitNodes.exitNodeId, exitNode.exitNodeId));
    await db
        .delete(resources)
        .where(eq(resources.resourceId, resource.resourceId));
    await db.delete(domains).where(eq(domains.domainId, domainId));
    await deleteTestOrg(orgId);
});

// The AI gateway trusts p-host over Host, so every router that reaches it has
// to overwrite whatever the client sent.
async function requestHeaders(routerName: string) {
    const traefikConfig = await getTraefikConfig(
        exitNode.exitNodeId,
        ["newt"],
        false,
        false,
        true,
        null,
        null,
        "http://gateway.internal:3004"
    );

    const router = traefikConfig.http.routers[routerName];
    assert.ok(router, `${routerName} was generated`);

    return Object.assign(
        {},
        ...router.middlewares.map(
            (name: string) =>
                traefikConfig.http.middlewares[name]?.headers
                    ?.customRequestHeaders
        )
    );
}

test("a public inference router overwrites p-host", async () => {
    const headers = await requestHeaders(
        `inference-r${resource.resourceId}-router`
    );

    assert.equal(headers["p-host"], fullDomain);
    // Host is left alone unless the gateway is overridden
    assert.equal(headers.Host, undefined);
});

test("a private inference router overwrites p-host", async () => {
    const headers = await requestHeaders(
        `inference-sr${siteResource.siteResourceId}-router`
    );

    assert.equal(headers["p-host"], siteFullDomain);
    assert.equal(headers.Host, undefined);
});

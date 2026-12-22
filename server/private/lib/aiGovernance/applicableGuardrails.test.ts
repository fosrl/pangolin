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
import { eq } from "drizzle-orm";
import {
    aiGuardrails,
    aiModels,
    aiProviders,
    clientOrgRoles,
    clients,
    db,
    resources,
    roles,
    siteResources,
    virtualApiKeys
} from "@server/db";
import type { GatewayGuardrailContext } from "@server/lib/aiGovernance/gatewayGuardrails";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { fetchApplicableGuardrails } from "./applicableGuardrails";

// One guardrail per scope, each told apart by the name of its only rule.

let orgId: string;
let otherOrgId: string;
let base: GatewayGuardrailContext;
const ids = {
    otherProvider: 0,
    resource: 0,
    siteResource: 0,
    role: 0,
    clientRole: 0,
    client: 0,
    key: testId("vak")
};

async function insertGuardrail(
    name: string,
    scope: Partial<typeof aiGuardrails.$inferInsert>
) {
    const now = Date.now();
    await db.insert(aiGuardrails).values({
        orgId,
        regexRules: JSON.stringify([{ name }]),
        createdAt: now,
        updatedAt: now,
        ...scope
    });
}

async function insertProvider(): Promise<number> {
    const now = Date.now();
    const [row] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name: testId("provider"),
            niceId: testId("provider"),
            type: "custom",
            upstreamUrl: "http://example.test",
            authType: "none",
            capabilities: "[]",
            createdAt: now,
            updatedAt: now
        })
        .returning({ providerId: aiProviders.providerId });
    return row.providerId;
}

async function insertModel(
    providerId: number,
    modelKey: string
): Promise<number> {
    const now = Date.now();
    const [row] = await db
        .insert(aiModels)
        .values({
            providerId,
            modelKey,
            name: modelKey,
            createdAt: now,
            updatedAt: now
        })
        .returning({ modelId: aiModels.modelId });
    return row.modelId;
}

async function names(
    overrides: Partial<GatewayGuardrailContext> = {}
): Promise<string[]> {
    const rows = await fetchApplicableGuardrails({ ...base, ...overrides });
    return rows.map((r) => JSON.parse(r.regexRules)[0].name).sort();
}

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    const now = Date.now();

    const providerId = await insertProvider();
    ids.otherProvider = await insertProvider();
    const modelId = await insertModel(providerId, "claude-*");
    const otherModelId = await insertModel(providerId, "gpt-*");

    const [resource] = await db
        .insert(resources)
        .values({ orgId, niceId: testId("res"), name: "r", mode: "inference" })
        .returning({ resourceId: resources.resourceId });
    ids.resource = resource.resourceId;
    const [siteResource] = await db
        .insert(siteResources)
        .values({ orgId, niceId: testId("sr"), name: "s", mode: "inference" })
        .returning({ siteResourceId: siteResources.siteResourceId });
    ids.siteResource = siteResource.siteResourceId;

    const [role, clientRole] = await db
        .insert(roles)
        .values([
            { orgId, name: testId("role") },
            { orgId, name: testId("role") }
        ])
        .returning({ roleId: roles.roleId });
    ids.role = role.roleId;
    ids.clientRole = clientRole.roleId;
    const [client] = await db
        .insert(clients)
        .values({
            orgId,
            niceId: testId("client"),
            name: "c",
            subnet: "100.9.251.1/20",
            type: "olm"
        })
        .returning({ clientId: clients.clientId });
    ids.client = client.clientId;
    await db
        .insert(clientOrgRoles)
        .values({ clientId: ids.client, orgId, roleId: ids.clientRole });
    await db.insert(virtualApiKeys).values({
        virtualApiKeyId: ids.key,
        orgId,
        kind: "manual",
        token: testId("token"),
        lastChars: "abcd",
        createdAt: now
    });

    await insertGuardrail("org", {});
    await insertGuardrail("other org", { orgId: otherOrgId });
    await insertGuardrail("provider", { providerId });
    await insertGuardrail("other provider", { providerId: ids.otherProvider });
    await insertGuardrail("model", { modelId });
    await insertGuardrail("other model", { modelId: otherModelId });
    await insertGuardrail("resource", { resourceId: ids.resource });
    await insertGuardrail("private resource", {
        siteResourceId: ids.siteResource
    });
    await insertGuardrail("role", { roleId: ids.role });
    await insertGuardrail("client role", { roleId: ids.clientRole });
    await insertGuardrail("key", { virtualApiKeyId: ids.key });

    base = {
        orgId,
        providerId,
        requestedModel: "claude-opus",
        resourceId: null,
        siteResourceId: null,
        roleIds: [],
        userId: null,
        machineClientId: null,
        virtualApiKeyId: null,
        host: "ai.example.test"
    };
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
});

test("org, provider and matching model guardrails apply to every request", async () => {
    assert.deepEqual(await names(), ["model", "org", "provider"]);
    assert.deepEqual(await names({ requestedModel: "other" }), [
        "org",
        "provider"
    ]);
    assert.deepEqual(await names({ providerId: ids.otherProvider }), [
        "org",
        "other provider"
    ]);
});

test("a public gateway adds its resource, the user's roles and the key", async () => {
    assert.deepEqual(
        await names({
            resourceId: ids.resource,
            roleIds: [ids.role],
            virtualApiKeyId: ids.key
        }),
        ["key", "model", "org", "provider", "resource", "role"]
    );
});

test("a machine client gets the guardrails of its own roles", async () => {
    assert.deepEqual(
        await names({
            siteResourceId: ids.siteResource,
            machineClientId: ids.client
        }),
        ["client role", "model", "org", "private resource", "provider"]
    );
});

test("a disabled guardrail is left out", async () => {
    const off = { providerId: ids.otherProvider };
    assert.ok((await names(off)).includes("other provider"));
    await db
        .update(aiGuardrails)
        .set({ enabled: false })
        .where(eq(aiGuardrails.providerId, ids.otherProvider));
    assert.deepEqual(await names(off), ["org"]);
});

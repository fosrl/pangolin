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
import type { NextFunction, Request, Response } from "express";
import {
    aiGovernanceLog,
    db,
    logsDb,
    resources,
    virtualApiKeys
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";
import type {
    AiGovernanceLogRow,
    QueryAiGovernanceLogsResponse
} from "@server/routers/aiGovernance/types";
import {
    exportAiGovernanceLogs,
    queryAiGovernanceLogs
} from "./queryAiGovernanceLogs";

let orgId: string;
let resourceId: number;
let manualKey: string;
let personalKey: string;
const now = Math.floor(Date.now() / 1000);

async function call(
    handler: typeof queryAiGovernanceLogs,
    query: Record<string, string>
): Promise<any> {
    let sent: any;
    const res = {
        setHeader: () => res,
        status: () => res,
        send: (body: any) => ((sent = body), res),
        json: (body: any) => ((sent = body), res)
    } as unknown as Response;
    await handler({ params: { orgId }, query } as unknown as Request, res, ((
        error?: unknown
    ) => {
        if (error) throw error;
    }) as NextFunction);
    return sent;
}

async function query(
    filters: Record<string, string> = {}
): Promise<QueryAiGovernanceLogsResponse> {
    return (await call(queryAiGovernanceLogs, filters)).data;
}

const hosts = (rows: AiGovernanceLogRow[]) => rows.map((r) => r.host).sort();

before(async () => {
    orgId = await createTestOrg();
    manualKey = `${orgId}-manual`;
    personalKey = `${orgId}-personal`;
    const [resource] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: `${orgId}-gw`,
            name: "Team gateway",
            resourceGuid: `${orgId}-guid`
        })
        .returning();
    resourceId = resource.resourceId;
    await db.insert(virtualApiKeys).values(
        [
            { virtualApiKeyId: manualKey, kind: "manual" as const, name: "CI" },
            { virtualApiKeyId: personalKey, kind: "user" as const, name: null }
        ].map((k) => ({
            ...k,
            orgId,
            token: "x",
            lastChars: "abcd",
            createdAt: now
        }))
    );
    const gateway = { resourceId, action: "blocked", rules: '["Email"]' };
    await logsDb.insert(aiGovernanceLog).values(
        [
            {
                host: "device",
                appId: "claude-code",
                action: "allowed",
                clientId: 999001,
                userId: "u1"
            },
            {
                host: "manual",
                ...gateway,
                virtualApiKeyId: manualKey,
                userId: "u1"
            },
            {
                host: "personal",
                ...gateway,
                virtualApiKeyId: personalKey,
                userId: "u2"
            },
            {
                host: "machine",
                action: "redacted",
                siteResourceId: resourceId,
                clientId: 999002
            }
        ].map((r) => ({ ...r, orgId, count: 1, timestamp: now - 60 }))
    );
});

after(async () => {
    if (!orgId) return;
    await logsDb
        .delete(aiGovernanceLog)
        .where(eq(aiGovernanceLog.orgId, orgId));
    await deleteTestOrg(orgId);
});

test("rows name the actor and the gateway resource", async () => {
    const { log } = await query();
    const row = (host: string) => log.find((r) => r.host === host)!;

    assert.equal(row("device").appId, "claude-code");
    assert.equal(row("device").actorType, "user");
    assert.equal(row("device").resourceType, null);

    assert.equal(row("manual").appId, null);
    assert.equal(row("manual").actorType, "virtualApiKey");
    assert.equal(row("manual").actor, "CI");
    assert.equal(row("manual").resourceName, "Team gateway");
    assert.equal(row("manual").resourceType, "public");

    // A personal key stands for its user
    assert.equal(row("personal").actorType, "user");
    assert.equal(row("personal").actorId, "u2");

    assert.equal(row("machine").actorType, "client");
    assert.equal(row("machine").resourceType, "private");
});

test("filters match the options offered for them", async () => {
    const { filterAttributes } = await query();
    assert.deepEqual(filterAttributes.actors.map((a) => a.value).sort(), [
        "client:999002",
        "user:u1",
        "user:u2",
        `virtualApiKey:${manualKey}`
    ]);
    assert.deepEqual(filterAttributes.resources.map((r) => r.value).sort(), [
        `private:${resourceId}`,
        `public:${resourceId}`
    ]);

    const find = async (f: Record<string, string>) =>
        hosts((await query(f)).log);
    assert.deepEqual(await find({ actor: `virtualApiKey:${manualKey}` }), [
        "manual"
    ]);
    assert.deepEqual(await find({ actor: "user:u1" }), ["device", "manual"]);
    assert.deepEqual(await find({ actor: "client:999002" }), ["machine"]);
    // Public and private resources can have the same id
    assert.deepEqual(await find({ resource: `public:${resourceId}` }), [
        "manual",
        "personal"
    ]);
    assert.deepEqual(await find({ resource: `private:${resourceId}` }), [
        "machine"
    ]);
    assert.deepEqual(await find({ appId: "none" }), [
        "machine",
        "manual",
        "personal"
    ]);
    assert.deepEqual(await find({ appId: "claude-code" }), ["device"]);
});

test("the export has the actor and resource", async () => {
    const csv: string = await call(exportAiGovernanceLogs, {
        actor: `virtualApiKey:${manualKey}`
    });
    assert.match(csv, /Team gateway/);
    assert.match(csv, /CI/);
});

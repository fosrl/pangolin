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

import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import {
    aiGovernanceLog,
    db,
    logsDb,
    eventStreamingCursors,
    eventStreamingDestinations,
    requestAuditLog
} from "@server/db";
import { createTestOrg, deleteTestOrg } from "@test/db";
import { LogStreamingManager } from "./LogStreamingManager";
import type { LogEvent } from "./types";

let quietOrg: string;
let busyOrg: string;

before(async () => {
    quietOrg = await createTestOrg();
    busyOrg = await createTestOrg();
});

after(async () => {
    mock.timers.reset();
    await logsDb
        .delete(requestAuditLog)
        .where(inArray(requestAuditLog.orgId, [quietOrg, busyOrg]));
    await logsDb
        .delete(aiGovernanceLog)
        .where(inArray(aiGovernanceLog.orgId, [quietOrg, busyOrg]));
    await deleteTestOrg(quietOrg);
    await deleteTestOrg(busyOrg);
});

async function addRequest(orgId: string): Promise<number> {
    const [row] = await logsDb
        .insert(requestAuditLog)
        .values({ orgId, timestamp: 1, action: true, reason: 100 })
        .returning({ id: requestAuditLog.id });
    return row.id;
}

async function createDestination() {
    const [dest] = await db
        .insert(eventStreamingDestinations)
        .values({
            orgId: quietOrg,
            type: "http",
            config: "",
            enabled: false,
            createdAt: 0,
            updatedAt: 0
        })
        .returning();
    return dest;
}

async function requestCursor(destinationId: number) {
    const [cursor] = await db
        .select()
        .from(eventStreamingCursors)
        .where(
            and(
                eq(eventStreamingCursors.destinationId, destinationId),
                eq(eventStreamingCursors.logType, "request")
            )
        );
    return cursor;
}

test("a new destination starts past every org's rows", async () => {
    const dest = await createDestination();
    await addRequest(quietOrg);
    const head = await addRequest(busyOrg);

    await new LogStreamingManager().initializeCursorsForDestination(
        dest.destinationId,
        quietOrg
    );

    const cursor = await requestCursor(dest.destinationId);
    assert.ok(cursor.lastSentId >= head);
});

test("a quiet org's cursor follows the table without missing rows", async () => {
    const dest = await createDestination();
    const manager = new LogStreamingManager();
    await manager.initializeCursorsForDestination(dest.destinationId, quietOrg);
    const start = (await requestCursor(dest.destinationId)).lastSentId;

    const sent: number[] = [];
    const provider = {
        type: "http",
        send: async (events: LogEvent[]) => {
            sent.push(...events.map((e) => e.id));
        }
    };
    const poll = () =>
        manager["processLogType"](dest, provider, "request", {
            advanced: false
        });

    mock.timers.enable({ apis: ["Date"], now: Date.now() });

    const other = await addRequest(busyOrg);
    await poll();
    mock.timers.tick(60_000);
    await poll();
    assert.equal(
        (await requestCursor(dest.destinationId)).lastSentId,
        start,
        "the head is too recent to skip to"
    );

    // Written after the head was read: must be sent, not skipped
    const own = await addRequest(quietOrg);
    mock.timers.tick(5 * 60_000);
    await poll();
    assert.deepEqual(sent, [own]);

    const later = await addRequest(busyOrg);
    mock.timers.tick(5 * 60_000);
    await poll();
    mock.timers.tick(5 * 60_000);
    await poll();
    const cursor = await requestCursor(dest.destinationId);
    assert.ok(later > other);
    assert.ok(cursor.lastSentId >= later);
    assert.deepEqual(sent, [own]);
});

test("AI governance events are sent with their rules as a list", async () => {
    const dest = await createDestination();
    const manager = new LogStreamingManager();
    await manager.initializeCursorsForDestination(dest.destinationId, quietOrg);

    const event = { action: "blocked", count: 2, timestamp: 1234 };
    const [own] = await logsDb
        .insert(aiGovernanceLog)
        .values({ ...event, orgId: quietOrg, rules: '["secrets","email"]' })
        .returning({ id: aiGovernanceLog.id });
    await logsDb.insert(aiGovernanceLog).values({ ...event, orgId: busyOrg });

    const sent: LogEvent[] = [];
    const provider = {
        type: "http",
        send: async (events: LogEvent[]) => {
            sent.push(...events);
        }
    };
    await manager["processLogType"](dest, provider, "aiGovernance", {
        advanced: false
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, own.id);
    assert.equal(sent[0].logType, "aiGovernance");
    assert.equal(sent[0].timestamp, 1234);
    assert.deepEqual(sent[0].data.rules, ["secrets", "email"]);
    assert.equal(sent[0].data.userEmail, null);
    assert.equal(sent[0].data.clientName, null);
});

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
import { LogQuota, type LogQuotaDeps } from "./logRateLimit";
import { LOG_RATE_LIMIT_WINDOW_SECONDS } from "@server/lib/billing/logRateLimits";

const WINDOW_MS = LOG_RATE_LIMIT_WINDOW_SECONDS * 1000;

function makeQuota(limit: number, overrides: Partial<LogQuotaDeps> = {}) {
    let now = 10 * WINDOW_MS;
    const shared = new Map<string, number>();
    const drops: string[] = [];
    const quota = new LogQuota({
        onDrop: async (orgId, type) => {
            drops.push(`${type}:${orgId}`);
        },
        getLimit: async () => limit,
        addToShared: async (key, delta) => {
            const total = (shared.get(key) ?? 0) + delta;
            shared.set(key, total);
            return total;
        },
        now: () => now,
        ...overrides
    });
    return {
        quota,
        shared,
        drops,
        advance: (ms: number) => {
            now += ms;
        }
    };
}

test("allows logs up to the limit and drops the rest", async () => {
    const { quota } = makeQuota(5);

    assert.equal(await quota.consume("org-a", "request", 3), 3);
    assert.equal(await quota.consume("org-a", "request", 3), 2);
    assert.equal(await quota.consume("org-a", "request"), 0);
});

test("counts each org and log type separately", async () => {
    const { quota } = makeQuota(2);

    assert.equal(await quota.consume("org-a", "request", 2), 2);
    assert.equal(await quota.consume("org-a", "request"), 0);
    assert.equal(await quota.consume("org-b", "request", 2), 2);
    assert.equal(await quota.consume("org-a", "connection", 2), 2);
});

test("resets at the start of the next window", async () => {
    const { quota, advance } = makeQuota(2);

    assert.equal(await quota.consume("org-a", "request", 5), 2);
    advance(WINDOW_MS);
    assert.equal(await quota.consume("org-a", "request", 5), 2);
});

test("counts logs allowed by other nodes once synced", async () => {
    const limit = 10;
    const { quota: nodeA, shared } = makeQuota(limit);
    const nodeB = new LogQuota({
        getLimit: async () => limit,
        addToShared: async (key, delta) => {
            const total = (shared.get(key) ?? 0) + delta;
            shared.set(key, total);
            return total;
        },
        onDrop: async () => {},
        now: () => 10 * WINDOW_MS
    });

    assert.equal(await nodeA.consume("org-a", "request", 6), 6);
    await nodeA.sync();
    assert.equal(await nodeB.consume("org-a", "request", 6), 6);
    await nodeB.sync();
    await nodeA.sync();

    // Both nodes now see 12 written, over the limit of 10
    assert.equal(await nodeA.consume("org-a", "request"), 0);
    assert.equal(await nodeB.consume("org-a", "request"), 0);
});

test("keeps counting locally when there is no shared store", async () => {
    const { quota } = makeQuota(4, { addToShared: async () => null });

    assert.equal(await quota.consume("org-a", "request", 3), 3);
    await quota.sync();
    assert.equal(await quota.consume("org-a", "request", 3), 1);
});

test("keeps counting locally when the shared store fails", async () => {
    const { quota } = makeQuota(4, {
        addToShared: async () => {
            throw new Error("redis down");
        }
    });

    assert.equal(await quota.consume("org-a", "request", 3), 3);
    await quota.sync();
    assert.equal(await quota.consume("org-a", "request", 3), 1);
});

test("reports a drop once per window, not for every dropped log", async () => {
    const { quota, drops, advance } = makeQuota(1);

    assert.equal(await quota.consume("org-a", "request"), 1);
    assert.deepEqual(drops, []);

    await quota.consume("org-a", "request");
    await quota.consume("org-a", "request", 5);
    assert.deepEqual(drops, ["request:org-a"]);

    advance(WINDOW_MS);
    await quota.consume("org-a", "request", 2);
    assert.deepEqual(drops, ["request:org-a", "request:org-a"]);
});

test("a failing drop report does not stop logs being limited", async () => {
    const { quota } = makeQuota(1, {
        onDrop: async () => {
            throw new Error("db down");
        }
    });

    assert.equal(await quota.consume("org-a", "request", 3), 1);
    assert.equal(await quota.consume("org-a", "request"), 0);
});

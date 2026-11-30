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

import { test, type TestContext } from "node:test";
import dns from "node:dns";
import assert from "node:assert/strict";
import { HttpLogDestination, parseRetryAfterMs } from "./HttpLogDestination";
import { PartialDeliveryError } from "./LogDestinationProvider";
import type { HttpConfig, LogEvent } from "../types";

type Reply = { status: number; headers?: Record<string, string> };

// `.invalid` can never resolve (RFC 6761), so nothing here can reach a real
// host. The outbound URL guard refuses loopback, so instead of a local server
// the tests stub fetch, and stub the guard's DNS lookup with an address from
// the discard-only prefix (RFC 6666), which the guard allows.
const HOOK_URL = "http://log-sink.invalid/hook";

// Answers each request with the next queued reply (200 once the queue is
// empty) and returns the request bodies. The real fetch and DNS lookup come
// back when the test ends.
function stubFetch(t: TestContext, replies: Reply[]): string[] {
    t.mock.method(dns.promises, "lookup", async () => [
        { address: "100::1", family: 6 }
    ]);
    const bodies: string[] = [];
    t.mock.method(
        globalThis,
        "fetch",
        async (input: unknown, init?: RequestInit) => {
            assert.equal(String(input), HOOK_URL);
            bodies.push(String(init?.body ?? ""));
            const reply = replies.shift() ?? { status: 200 };
            return new Response(null, {
                status: reply.status,
                headers: reply.headers
            });
        }
    );
    return bodies;
}

function makeEvents(count: number): LogEvent[] {
    return Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        logType: "action",
        orgId: "org",
        timestamp: 1_700_000_000 + i,
        data: { n: i + 1 }
    })) as LogEvent[];
}

function makeDestination(): HttpLogDestination {
    return new HttpLogDestination({
        name: "test",
        url: HOOK_URL,
        authType: "none",
        headers: [],
        format: "json_single",
        useBodyTemplate: false
    } as HttpConfig);
}

test("a failure after some events were delivered reports how many", async (t) => {
    // Third request fails with a non-retryable error after two succeed
    const bodies = stubFetch(t, [
        { status: 200 },
        { status: 200 },
        { status: 500 }
    ]);

    await assert.rejects(
        makeDestination().send(makeEvents(5)),
        (err) => err instanceof PartialDeliveryError && err.deliveredCount === 2
    );
    assert.equal(bodies.length, 3, "sending stops at the failure");
});

test("a failure on the first event is not a partial delivery", async (t) => {
    stubFetch(t, [{ status: 500 }]);

    await assert.rejects(
        makeDestination().send(makeEvents(3)),
        (err) => err instanceof Error && !(err instanceof PartialDeliveryError)
    );
});

test("a short 429 is waited out and the same event is resent", async (t) => {
    const bodies = stubFetch(t, [
        { status: 200 },
        { status: 429, headers: { "Retry-After": "0" } },
        { status: 200 }
    ]);

    await makeDestination().send(makeEvents(2));
    assert.equal(bodies.length, 3);
    assert.equal(bodies[1], bodies[2]);
});

test("a long Retry-After fails at once and reports the delivered events", async (t) => {
    const bodies = stubFetch(t, [
        { status: 200 },
        { status: 429, headers: { "Retry-After": "3600" } }
    ]);

    await assert.rejects(
        makeDestination().send(makeEvents(3)),
        (err) => err instanceof PartialDeliveryError && err.deliveredCount === 1
    );
    assert.equal(bodies.length, 2, "no in-place retry for long waits");
});

test("parseRetryAfterMs reads seconds and HTTP dates", () => {
    assert.equal(parseRetryAfterMs("2"), 2000);
    assert.equal(parseRetryAfterMs("0.5"), 500);
    assert.equal(parseRetryAfterMs(null), 1000, "missing header uses default");
    assert.equal(parseRetryAfterMs("soon"), 1000, "garbage uses default");

    const fromDate = parseRetryAfterMs(
        new Date(Date.now() + 5000).toUTCString()
    );
    assert.ok(
        fromDate > 3000 && fromDate <= 5000,
        `HTTP date should parse to about 5s, got ${fromDate}`
    );
});

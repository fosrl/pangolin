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
// the tests hand the destination a stub fetch, and stub the guard's DNS lookup
// with a public address (allowed even on SaaS) that is never dialled.
const HOOK_URL = "http://log-sink.invalid/hook";

type FetchStub = NonNullable<
    ConstructorParameters<typeof HttpLogDestination>[1]
>;

// Answers each request with the next queued reply (200 once the queue is
// empty) and records the request bodies. The real DNS lookup comes back when
// the test ends.
function stubFetch(
    t: TestContext,
    replies: Reply[]
): { bodies: string[]; fetch: FetchStub } {
    t.mock.method(dns.promises, "lookup", async () => [
        { address: "1.1.1.1", family: 4 }
    ]);
    const bodies: string[] = [];
    const fetch = async (url: string, init: { body?: string }) => {
        assert.equal(url, HOOK_URL);
        bodies.push(init.body ?? "");
        const reply = replies.shift() ?? { status: 200 };
        return new Response(null, {
            status: reply.status,
            headers: reply.headers
        });
    };
    return { bodies, fetch };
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

function makeDestination(fetch: FetchStub): HttpLogDestination {
    return new HttpLogDestination(
        {
            name: "test",
            url: HOOK_URL,
            authType: "none",
            headers: [],
            format: "json_single",
            useBodyTemplate: false
        } as HttpConfig,
        fetch
    );
}

test("a failure after some events were delivered reports how many", async (t) => {
    // Third request fails with a non-retryable error after two succeed
    const { bodies, fetch } = stubFetch(t, [
        { status: 200 },
        { status: 200 },
        { status: 500 }
    ]);

    await assert.rejects(
        makeDestination(fetch).send(makeEvents(5)),
        (err) => err instanceof PartialDeliveryError && err.deliveredCount === 2
    );
    assert.equal(bodies.length, 3, "sending stops at the failure");
});

test("a failure on the first event is not a partial delivery", async (t) => {
    const { fetch } = stubFetch(t, [{ status: 500 }]);

    await assert.rejects(
        makeDestination(fetch).send(makeEvents(3)),
        (err) => err instanceof Error && !(err instanceof PartialDeliveryError)
    );
});

test("a short 429 is waited out and the same event is resent", async (t) => {
    const { bodies, fetch } = stubFetch(t, [
        { status: 200 },
        { status: 429, headers: { "Retry-After": "0" } },
        { status: 200 }
    ]);

    await makeDestination(fetch).send(makeEvents(2));
    assert.equal(bodies.length, 3);
    assert.equal(bodies[1], bodies[2]);
});

test("a long Retry-After fails at once and reports the delivered events", async (t) => {
    const { bodies, fetch } = stubFetch(t, [
        { status: 200 },
        { status: 429, headers: { "Retry-After": "3600" } }
    ]);

    await assert.rejects(
        makeDestination(fetch).send(makeEvents(3)),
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

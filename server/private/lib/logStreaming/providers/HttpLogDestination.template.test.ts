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
import { HttpLogDestination, renderDataField } from "./HttpLogDestination";
import type { HttpConfig, LogEvent } from "../types";

// `.invalid` can never resolve (RFC 6761), so nothing here can reach a real
// host. The outbound URL guard refuses loopback, so instead of a local server
// the tests hand the destination a stub fetch, and stub the guard's DNS lookup
// with a public address (allowed even on SaaS) that is never dialled.
const HOOK_URL = "http://log-sink.invalid/hook";

type FetchStub = NonNullable<
    ConstructorParameters<typeof HttpLogDestination>[1]
>;

// Stubs the guard's DNS lookup until the test ends, and returns a fetch that
// records the request bodies.
function stubFetch(t: TestContext): { bodies: string[]; fetch: FetchStub } {
    t.mock.method(dns.promises, "lookup", async () => [
        { address: "1.1.1.1", family: 4 }
    ]);
    const bodies: string[] = [];
    const fetch = async (_url: string, init: { body?: string }) => {
        bodies.push(init.body ?? "");
        return new Response(null, { status: 204 });
    };
    return { bodies, fetch };
}

function makeDestination(
    fetch: FetchStub,
    bodyTemplate: string,
    url = HOOK_URL
) {
    return new HttpLogDestination(
        {
            name: "test",
            url,
            authType: "none",
            headers: [],
            format: "json_single",
            useBodyTemplate: true,
            bodyTemplate
        } as HttpConfig,
        fetch
    );
}

// A request-log row, shaped like the ones LogStreamingManager streams.
// It has its own epoch `timestamp` column, which must not shadow {{timestamp}}.
const requestEvent: LogEvent = {
    id: 7,
    logType: "request",
    orgId: "org-1",
    timestamp: 1_700_000_000,
    data: {
        id: 7,
        orgId: "org-1",
        timestamp: 1_700_000_000,
        path: '/api/"quoted"\\path',
        method: "GET",
        reason: 100,
        tls: true,
        userId: null,
        headers: { "x-a": "1" },
        note: "contains {{event}} literally"
    }
};

// Sends one event through a json_single destination using `template` and
// returns the parsed body that would have been posted.
async function render(t: TestContext, template: string): Promise<any> {
    const { bodies, fetch } = stubFetch(t);
    await makeDestination(fetch, template).send([requestEvent]);
    assert.equal(bodies.length, 1, "one request per event");
    return JSON.parse(bodies[0]);
}

test("single fields expand inside quoted strings (Discord-style template)", async (t) => {
    // The kind of template from #4129
    const body = await render(
        t,
        `{
        "content": "Pangolin {{event}} in {{orgId}}",
        "embeds": [{
            "title": "{{timestamp}}",
            "description": "{{method}} {{path}}",
            "fields": [
                { "name": "Reason", "value": "{{reason}}", "inline": true },
                { "name": "TLS", "value": "{{tls}}", "inline": true },
                { "name": "User", "value": "{{userId}}", "inline": true },
                { "name": "Headers", "value": "{{headers}}" }
            ]
        }]
    }`
    );

    assert.equal(body.content, "Pangolin request in org-1");
    const embed = body.embeds[0];
    assert.equal(
        embed.title,
        "2023-11-14T22:13:20.000Z",
        "{{timestamp}} stays the ISO event time, not the row's epoch column"
    );
    assert.equal(
        embed.description,
        'GET /api/"quoted"\\path',
        "quotes and backslashes survive"
    );
    assert.deepEqual(
        embed.fields.map((f: { value: string }) => f.value),
        ["100", "true", "", '{"x-a":"1"}']
    );
});

test("unquoted scalars keep their type and {{data}} is the raw row", async (t) => {
    const body = await render(
        t,
        `{ "reason": {{reason}}, "tls": {{tls}}, "payload": {{data}} }`
    );
    assert.equal(body.reason, 100);
    assert.equal(body.tls, true);
    assert.equal(body.payload.path, requestEvent.data.path);
    assert.equal(body.payload.timestamp, 1_700_000_000);
});

test("values are not expanded again and unknown placeholders stay as-is", async (t) => {
    const body = await render(
        t,
        `{ "note": "{{note}}", "missing": "{{doesNotExist}}" }`
    );
    assert.equal(body.note, "contains {{event}} literally");
    assert.equal(body.missing, "{{doesNotExist}}");
});

test("the example template from the destination form is unchanged", async (t) => {
    const body = await render(
        t,
        `{ "event": "{{event}}", "timestamp": "{{timestamp}}", "data": {{data}} }`
    );
    assert.deepEqual(body, {
        event: "request",
        timestamp: "2023-11-14T22:13:20.000Z",
        data: requestEvent.data
    });
});

test("templating doesn't bypass the outbound URL guard", async (t) => {
    const { bodies, fetch } = stubFetch(t);
    await assert.rejects(
        makeDestination(
            fetch,
            `{ "org": "{{orgId}}" }`,
            "http://127.0.0.1:9/hook"
        ).send([requestEvent])
    );
    assert.equal(bodies.length, 0, "nothing is posted to loopback");
});

test("renderDataField JSON-escapes values for use inside a string", () => {
    assert.equal(renderDataField('a"b\n'), 'a\\"b\\n');
    assert.equal(renderDataField(0), "0", "zero is not treated as empty");
    assert.equal(renderDataField(false), "false");
    assert.equal(renderDataField(undefined), "");
    assert.equal(renderDataField([1, "x"]), '[1,\\"x\\"]');
});

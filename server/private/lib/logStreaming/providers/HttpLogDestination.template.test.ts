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

// Run with: npx tsx server/private/lib/logStreaming/providers/HttpLogDestination.template.test.ts

import { assertEquals } from "@test/assert";
import { HttpLogDestination, renderDataField } from "./HttpLogDestination";
import type { HttpConfig, LogEvent } from "../types";

// The destination must point at a public address: the outbound URL guard
// always refuses loopback, so these tests stub fetch instead of running a
// local server. An IP literal keeps the guard from doing a DNS lookup.
const HOOK_URL = "http://93.184.215.14/hook";

// Replaces global fetch for the duration of `fn`, recording each request body.
async function withStubbedFetch<T>(
    fn: (bodies: string[]) => Promise<T>
): Promise<T> {
    const realFetch = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ""));
        return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
        return await fn(bodies);
    } finally {
        globalThis.fetch = realFetch;
    }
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
async function render(template: string): Promise<unknown> {
    return withStubbedFetch(async (bodies) => {
        const dest = new HttpLogDestination({
            name: "test",
            url: HOOK_URL,
            authType: "none",
            headers: [],
            format: "json_single",
            useBodyTemplate: true,
            bodyTemplate: template
        } as HttpConfig);
        await dest.send([requestEvent]);
        assertEquals(bodies.length, 1, "one request per event");
        return JSON.parse(bodies[0]);
    });
}

async function testDiscordStyleTemplate() {
    // The kind of template from #4129: single fields inside quoted strings.
    const body = (await render(`{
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
    }`)) as any;

    assertEquals(typeof body, "object", "body should be a JSON object");
    assertEquals(
        body.content,
        "Pangolin request in org-1",
        "{{orgId}} expands inside a quoted string"
    );
    const embed = body.embeds[0];
    assertEquals(
        embed.title,
        "2023-11-14T22:13:20.000Z",
        "{{timestamp}} stays the ISO event time, not the row's epoch column"
    );
    assertEquals(
        embed.description,
        'GET /api/"quoted"\\path',
        "string fields are escaped so quotes and backslashes survive"
    );
    assertEquals(embed.fields[0].value, "100", "numbers render as text");
    assertEquals(embed.fields[1].value, "true", "booleans render as text");
    assertEquals(embed.fields[2].value, "", "null renders as empty text");
    assertEquals(
        embed.fields[3].value,
        '{"x-a":"1"}',
        "objects render as their JSON text"
    );
}

async function testUnquotedScalarsAndRawData() {
    const body = (await render(
        `{ "reason": {{reason}}, "tls": {{tls}}, "payload": {{data}} }`
    )) as any;
    assertEquals(body.reason, 100, "unquoted numbers stay numbers");
    assertEquals(body.tls, true, "unquoted booleans stay booleans");
    assertEquals(
        body.payload.path,
        requestEvent.data.path,
        "{{data}} keeps string values intact"
    );
    assertEquals(
        body.payload.timestamp,
        1_700_000_000,
        "{{data}} still inserts the raw row"
    );
}

async function testNoReExpansionAndUnknownPlaceholders() {
    const body = (await render(
        `{ "note": "{{note}}", "missing": "{{doesNotExist}}" }`
    )) as any;
    assertEquals(
        body.note,
        "contains {{event}} literally",
        "placeholders inside a value are not expanded again"
    );
    assertEquals(
        body.missing,
        "{{doesNotExist}}",
        "placeholders that name no field are left as-is"
    );
}

async function testExistingTemplateUnchanged() {
    // The example template shown in the destination form.
    const body = (await render(
        `{ "event": "{{event}}", "timestamp": "{{timestamp}}", "data": {{data}} }`
    )) as any;
    assertEquals(body.event, "request", "{{event}} is the log type");
    assertEquals(
        body.timestamp,
        "2023-11-14T22:13:20.000Z",
        "{{timestamp}} is the ISO event time"
    );
    assertEquals(
        JSON.stringify(body.data),
        JSON.stringify(requestEvent.data),
        "{{data}} is the whole row"
    );
}

async function testOutboundGuardStillApplies() {
    // Templating must not bypass the outbound URL guard.
    await withStubbedFetch(async (bodies) => {
        const dest = new HttpLogDestination({
            name: "test",
            url: "http://127.0.0.1:9/hook",
            authType: "none",
            headers: [],
            format: "json_single",
            useBodyTemplate: true,
            bodyTemplate: `{ "org": "{{orgId}}" }`
        } as HttpConfig);
        let failed = false;
        try {
            await dest.send([requestEvent]);
        } catch {
            failed = true;
        }
        assertEquals(failed, true, "a loopback destination is refused");
        assertEquals(bodies.length, 0, "nothing is posted to it");
    });
}

function testRenderDataField() {
    assertEquals(
        renderDataField('a"b\n'),
        'a\\"b\\n',
        "strings are JSON-escaped"
    );
    assertEquals(renderDataField(0), "0", "zero is not treated as empty");
    assertEquals(
        renderDataField(false),
        "false",
        "false is not treated as empty"
    );
    assertEquals(renderDataField(undefined), "", "undefined is empty");
    assertEquals(
        renderDataField([1, "x"]),
        '[1,\\"x\\"]',
        "arrays become escaped JSON text"
    );
}

async function runTests() {
    console.log("Running HttpLogDestination template tests...");
    await testDiscordStyleTemplate();
    await testUnquotedScalarsAndRawData();
    await testNoReExpansionAndUnknownPlaceholders();
    await testExistingTemplateUnchanged();
    await testOutboundGuardStillApplies();
    testRenderDataField();
    console.log("All HttpLogDestination template tests passed!");
}

runTests().catch((err) => {
    console.error("Test failed:", err);
    process.exit(1);
});

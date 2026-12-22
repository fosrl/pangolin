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
import {
    buildTestEvent,
    sendTestEvent,
    signTestEventRequest,
    verifyTestEventRequest
} from "./testEvent";

const request = { orgId: "org-1", type: "http", config: '{"url":"x"}' };

test("a signed test request verifies and parses back", () => {
    const { body, signature } = signTestEventRequest(request);
    const parsed = verifyTestEventRequest(body, signature);
    assert.ok(parsed);
    assert.equal(parsed.orgId, request.orgId);
    assert.equal(parsed.type, request.type);
    assert.equal(parsed.config, request.config);
});

test("a test request with a changed body is refused", () => {
    const { body, signature } = signTestEventRequest(request);
    const tampered = body.replace("org-1", "org-2");
    assert.equal(verifyTestEventRequest(tampered, signature), null);
});

test("a test request without a signature is refused", () => {
    const { body } = signTestEventRequest(request);
    assert.equal(verifyTestEventRequest(body, undefined), null);
    assert.equal(verifyTestEventRequest(body, "not-hex"), null);
});

test("an old test request is refused", (t) => {
    const realNow = Date.now;
    t.after(() => {
        Date.now = realNow;
    });
    Date.now = () => realNow() - 5 * 60_000;
    const { body, signature } = signTestEventRequest(request);
    Date.now = realNow;
    assert.equal(verifyTestEventRequest(body, signature), null);
});

test("the test event is an action event for the org and marked as a test", () => {
    const event = buildTestEvent("org-1");
    assert.equal(event.logType, "action");
    assert.equal(event.orgId, "org-1");
    assert.equal(event.data.orgId, "org-1");
    assert.equal(event.data.test, true);
});

test("sending a test event with a config that is not JSON fails without throwing", async () => {
    const result = await sendTestEvent("org-1", "http", "{not json");
    assert.equal(result.success, false);
    assert.equal(result.error, "Invalid destination configuration");
});

test("sending a test event to an unknown destination type fails without throwing", async () => {
    const result = await sendTestEvent("org-1", "kafka", "{}");
    assert.equal(result.success, false);
    assert.match(result.error ?? "", /Unsupported destination type/);
});

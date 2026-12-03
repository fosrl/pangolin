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
import { RateLimitService } from "./rateLimit";

// Uses Redis when it is configured, the in-memory path otherwise.
const rateLimitService = new RateLimitService();
after(() => rateLimitService.cleanup());

function generateClientId() {
    return "client-" + Math.random().toString(36).substring(2, 15);
}

test("Should allow requests under the limit", async () => {
    const clientId = generateClientId();
    const maxRequests = 5;

    for (let i = 0; i < maxRequests - 1; i++) {
        const result = await rateLimitService.checkRateLimit(
            clientId,
            undefined,
            maxRequests
        );
        assert.ok(!result.isLimited, `Request ${i + 1} should be allowed`);
        assert.ok(
            result.totalHits === i + 1,
            `Expected ${i + 1} hits, got ${result.totalHits}`
        );
    }
});

test("Should block requests over the limit", async () => {
    const clientId = generateClientId();
    const maxRequests = 30;

    // Use up all allowed requests
    for (let i = 0; i < maxRequests - 1; i++) {
        const result = await rateLimitService.checkRateLimit(
            clientId,
            undefined,
            maxRequests
        );
        assert.ok(!result.isLimited, `Request ${i + 1} should be allowed`);
    }

    // Next request should be blocked
    const blockedResult = await rateLimitService.checkRateLimit(
        clientId,
        undefined,
        maxRequests
    );
    assert.ok(blockedResult.isLimited, "Request should be blocked");
    assert.ok(
        blockedResult.reason === "global",
        "Should be blocked for global reason"
    );
});

test("Should handle message type limits", async () => {
    const clientId = generateClientId();
    const globalMax = 10;
    const messageTypeMax = 2;

    // Send messages of type 'ping' up to the limit
    for (let i = 0; i < messageTypeMax - 1; i++) {
        const result = await rateLimitService.checkRateLimit(
            clientId,
            "ping",
            globalMax,
            messageTypeMax
        );
        assert.ok(!result.isLimited, `Ping message ${i + 1} should be allowed`);
    }

    // Next 'ping' should be blocked
    const blockedResult = await rateLimitService.checkRateLimit(
        clientId,
        "ping",
        globalMax,
        messageTypeMax
    );
    assert.ok(blockedResult.isLimited, "Ping message should be blocked");
    assert.ok(
        blockedResult.reason === "message_type:ping",
        "Should be blocked for message type"
    );

    // Other message types should still work
    const otherResult = await rateLimitService.checkRateLimit(
        clientId,
        "pong",
        globalMax,
        messageTypeMax
    );
    assert.ok(!otherResult.isLimited, "Pong message should be allowed");
});

test("Should reset client correctly", async () => {
    const clientId = generateClientId();
    const maxRequests = 3;

    // Use up some requests
    await rateLimitService.checkRateLimit(clientId, undefined, maxRequests);
    await rateLimitService.checkRateLimit(clientId, "test", maxRequests);

    // Reset the client
    await rateLimitService.resetKey(clientId);

    // Should be able to make fresh requests
    const result = await rateLimitService.checkRateLimit(
        clientId,
        undefined,
        maxRequests
    );
    assert.ok(!result.isLimited, "Request after reset should be allowed");
    assert.ok(result.totalHits === 1, "Should have 1 hit after reset");
});

test("Should handle different clients independently", async () => {
    const client1 = generateClientId();
    const client2 = generateClientId();
    const maxRequests = 2;

    // Client 1 uses up their limit
    await rateLimitService.checkRateLimit(client1, undefined, maxRequests);
    await rateLimitService.checkRateLimit(client1, undefined, maxRequests);
    const client1Blocked = await rateLimitService.checkRateLimit(
        client1,
        undefined,
        maxRequests
    );
    assert.ok(client1Blocked.isLimited, "Client 1 should be blocked");

    // Client 2 should still be able to make requests
    const client2Result = await rateLimitService.checkRateLimit(
        client2,
        undefined,
        maxRequests
    );
    assert.ok(!client2Result.isLimited, "Client 2 should not be blocked");
    assert.ok(client2Result.totalHits === 1, "Client 2 should have 1 hit");
});

test("Should decrement correctly", async () => {
    const clientId = generateClientId();
    const maxRequests = 5;

    // Make some requests
    await rateLimitService.checkRateLimit(clientId, undefined, maxRequests);
    await rateLimitService.checkRateLimit(clientId, undefined, maxRequests);
    let result = await rateLimitService.checkRateLimit(
        clientId,
        undefined,
        maxRequests
    );
    assert.ok(result.totalHits === 3, "Should have 3 hits before decrement");

    // Decrement
    await rateLimitService.decrementRateLimit(clientId);

    // Next request should reflect the decrement
    result = await rateLimitService.checkRateLimit(
        clientId,
        undefined,
        maxRequests
    );
    assert.ok(
        result.totalHits === 3,
        "Should have 3 hits after decrement + increment"
    );
});

test("Should sync pending data", async () => {
    await rateLimitService.forceSyncAllPendingData();
});

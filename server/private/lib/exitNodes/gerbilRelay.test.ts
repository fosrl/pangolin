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

import { beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { redisManager } from "#private/lib/redis";
import { relayToExitNode } from "./gerbilRelay";

type Reply = { ok: true; data: unknown } | { ok: false; error: string };

// what each get() and publish() does, in order
let listeners: (string | null)[] = [];
let replies: Reply[] = [];
let respond: (channel: string, message: string) => void;

mock.method(redisManager, "get", async () => listeners.shift() ?? null);
mock.method(
    redisManager,
    "subscribe",
    async (_channel: string, callback: typeof respond) => {
        respond = callback;
        return true;
    }
);
const publish = mock.method(
    redisManager,
    "publish",
    async (_channel: string, message: string) => {
        const { requestId, replyTo } = JSON.parse(message);
        respond(replyTo, JSON.stringify({ requestId, ...replies.shift() }));
        return true;
    }
);

const request = { localPath: "/peer", data: {} };

describe("relayToExitNode", () => {
    beforeEach(() => {
        publish.mock.resetCalls();
    });

    test("retries when nobody was listening", async () => {
        listeners = [null, "listener"];
        replies = [{ ok: true, data: "done" }];

        assert.equal(await relayToExitNode("a", request), "done");
        assert.equal(publish.mock.callCount(), 1);
    });

    test("gives up after the second attempt", async () => {
        listeners = [null, null, "listener"];

        await assert.rejects(relayToExitNode("a", request), /is listening/);
        assert.equal(publish.mock.callCount(), 0);
    });

    test("does not retry an error from gerbil", async () => {
        listeners = ["listener", "listener"];
        replies = [{ ok: false, error: "bad peer" }];

        await assert.rejects(relayToExitNode("a", request), /bad peer/);
        assert.equal(publish.mock.callCount(), 1);
    });
});

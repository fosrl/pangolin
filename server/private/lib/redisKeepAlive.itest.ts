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

// Runs keepConnectionAlive against a real Redis through a TCP proxy that can
// freeze its open connections: it drops their data both ways but keeps the
// sockets open, as when a remote pop's WireGuard tunnel moves to another
// server pod. New connections through the proxy still work. Integration test,
// so `npm test` doesn't pick it up:
//
//   docker run -d --name ws-gw-test -p 16399:6379 redis:7-alpine
//   REDIS_KEEPALIVE_TEST_REDIS_PORT=16399 npm run test:integration

import net from "net";
import { randomUUID } from "crypto";
import Redis from "ioredis";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { keepConnectionAlive } from "./redisKeepAlive";

const redisPort = Number(process.env.REDIS_KEEPALIVE_TEST_REDIS_PORT);
if (!redisPort) {
    throw new Error(
        "Set REDIS_KEEPALIVE_TEST_REDIS_PORT (see the top of this file)"
    );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Pair = { client: net.Socket; upstream: net.Socket; frozen: boolean };
const pairs: Pair[] = [];

const proxy = net.createServer((client) => {
    const upstream = net.connect(redisPort, "127.0.0.1");
    const pair: Pair = { client, upstream, frozen: false };
    pairs.push(pair);
    client.on("data", (data) => {
        if (!pair.frozen) upstream.write(data);
    });
    upstream.on("data", (data) => {
        if (!pair.frozen) client.write(data);
    });
    // a frozen connection never closes: that is the point
    const close = () => {
        if (pair.frozen) return;
        client.destroy();
        upstream.destroy();
    };
    client.on("close", close);
    upstream.on("close", close);
    client.on("error", () => {});
    upstream.on("error", () => {});
});

function freezeOpenConnections() {
    for (const pair of pairs) pair.frozen = true;
}

let proxyPort = 0;
const clients: Redis[] = [];
const timers: NodeJS.Timeout[] = [];

function proxiedClient(): Redis {
    const client = new Redis({
        host: "127.0.0.1",
        port: proxyPort,
        enableReadyCheck: false,
        retryStrategy: () => 50
    });
    client.on("error", () => {});
    clients.push(client);
    return client;
}

function watch(client: Redis, warnings: string[]) {
    timers.push(
        keepConnectionAlive(client, {
            name: "test client",
            log: { warn: (message) => warnings.push(message) },
            intervalMs: 100,
            timeoutMs: 300
        })
    );
}

async function ready(client: Redis) {
    if (client.status !== "ready") {
        await new Promise((resolve) => client.once("ready", resolve));
    }
}

before(async () => {
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    proxyPort = (proxy.address() as net.AddressInfo).port;
});

after(async () => {
    timers.forEach(clearInterval);
    clients.forEach((client) => client.disconnect());
    for (const pair of pairs) {
        pair.client.destroy();
        pair.upstream.destroy();
    }
    await new Promise((resolve) => proxy.close(resolve));
});

test(
    "a subscriber whose connection goes silent reconnects and gets messages again",
    {
        timeout: 15_000
    },
    async () => {
        const channel = `keepalive-test:${randomUUID()}`;
        const publisher = new Redis({ host: "127.0.0.1", port: redisPort });
        clients.push(publisher);

        const subscriber = proxiedClient();
        const received: string[] = [];
        subscriber.on("message", (_channel, message) => received.push(message));
        await subscriber.subscribe(channel);

        const warnings: string[] = [];
        watch(subscriber, warnings);

        freezeOpenConnections();
        await publisher.publish(channel, "lost");

        // the dead connection is dropped and the new one resubscribes
        while (!received.includes("after")) {
            await publisher.publish(channel, "after");
            await sleep(100);
        }
        assert.equal(received.includes("lost"), false);
        assert.equal(warnings.length >= 1, true);
    }
);

test(
    "a command sent on a silent connection is resent after the reconnect",
    {
        timeout: 15_000
    },
    async () => {
        const key = `keepalive-test:${randomUUID()}`;
        const client = proxiedClient();
        await ready(client);
        watch(client, []);

        freezeOpenConnections();
        await client.set(key, "v");

        const direct = new Redis({ host: "127.0.0.1", port: redisPort });
        clients.push(direct);
        assert.equal(await direct.get(key), "v");
        await direct.del(key);
    }
);

test(
    "a healthy idle connection is left alone",
    { timeout: 15_000 },
    async () => {
        const client = proxiedClient();
        await ready(client);
        let reconnects = 0;
        client.on("reconnecting", () => reconnects++);

        const warnings: string[] = [];
        watch(client, warnings);
        await sleep(1500);

        assert.deepEqual(warnings, []);
        assert.equal(reconnects, 0);
    }
);

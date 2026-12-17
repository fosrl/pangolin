import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import type { AddressInfo } from "node:net";
import express from "express";
import rateLimit from "express-rate-limit";
import {
    aiModels,
    aiProviders,
    clients,
    clientOrgRoles,
    clientSiteResources,
    db,
    exitNodes,
    roles,
    roleSiteResources,
    siteResourceAiProviders,
    siteResources,
    users
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getAiGatewayTrustToken } from "@server/lib/aiGatewayTrust";
import { handleAiGatewayProxy } from "./pipeline";

// Drives the real private-gateway handler with a request whose source IP is a
// client tunnel address, as it is behind Traefik, against a local upstream.

const HOST = `${testId("gw")}.example.test`;
const EXIT_NODE_ADDRESS = "100.77.0.1/24";

// The gateway refuses loopback upstreams, so serve the fake upstream on the
// host's own non-loopback address.
const upstreamHost = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address as string;
assert.ok(upstreamHost, "needs a non-loopback IPv4 address");

let orgId: string;
let userId: string;
let exitNodeId: number;
let siteResourceId: number;
let grantedRole: number;
let otherRole: number;
let upstream: http.Server;
let gateway: http.Server;
let gatewayPort: number;
let upstreamHits = 0;

async function insertClient(
    ip: string,
    owner: string | null,
    roleId?: number
): Promise<number> {
    const [row] = await db
        .insert(clients)
        .values({
            orgId,
            niceId: testId("client"),
            name: testId("client"),
            subnet: "100.9.251.1/20",
            exitNodeSubnet: `${ip}/30`,
            type: "olm",
            userId: owner
        })
        .returning({ clientId: clients.clientId });
    if (roleId !== undefined) {
        await db
            .insert(clientOrgRoles)
            .values({ clientId: row.clientId, orgId, roleId });
    }
    return row.clientId;
}

async function call(ip: string): Promise<{ status: number; body: any }> {
    const response = await fetch(
        `http://127.0.0.1:${gatewayPort}/v1/messages`,
        {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "p-host": HOST,
                // Behind Traefik the source IP is the client's tunnel address.
                "x-forwarded-for": ip,
                "x-pangolin-ai-gateway-auth": getAiGatewayTrustToken(),
                "x-pangolin-ai-gateway-resource-type": "site-resource"
            },
            body: JSON.stringify({
                model: "test-model",
                max_tokens: 1,
                messages: [{ role: "user", content: "hi" }]
            })
        }
    );
    return { status: response.status, body: await response.json() };
}

before(async () => {
    orgId = await createTestOrg();
    userId = testId("user");
    await db.insert(users).values({
        userId,
        email: `${userId}@example.com`,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString(),
        emailVerified: true,
        twoFactorEnabled: false
    });

    upstream = http.createServer((req, res) => {
        upstreamHits++;
        req.resume();
        res.setHeader("content-type", "application/json");
        res.end(
            JSON.stringify({
                id: "msg_test",
                type: "message",
                role: "assistant",
                model: "test-model",
                content: [{ type: "text", text: "ok" }],
                stop_reason: "end_turn",
                usage: { input_tokens: 1, output_tokens: 1 }
            })
        );
    });
    await new Promise<void>((r) => upstream.listen(0, upstreamHost, r));
    const port = (upstream.address() as AddressInfo).port;

    const app = express();
    app.set("trust proxy", true);
    app.use(express.json());
    // The real gateway sits behind the API server's rate limiter; this keeps
    // the test route rate-limited too.
    app.use(rateLimit({ windowMs: 60_000, limit: 1000 }));
    app.post("/v1/messages", (req, res) =>
        handleAiGatewayProxy(req, res, "anthropic_messages")
    );
    gateway = http.createServer(app);
    await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
    gatewayPort = (gateway.address() as AddressInfo).port;

    const [exitNode] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit"),
            address: EXIT_NODE_ADDRESS,
            endpoint: "127.0.0.1",
            publicKey: testId("key"),
            listenPort: 51820
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });
    exitNodeId = exitNode.exitNodeId;

    const [siteResource] = await db
        .insert(siteResources)
        .values({
            orgId,
            niceId: testId("sr"),
            name: testId("sr"),
            mode: "inference",
            fullDomain: HOST
        })
        .returning({ siteResourceId: siteResources.siteResourceId });
    siteResourceId = siteResource.siteResourceId;

    const [granted, other] = await db
        .insert(roles)
        .values([
            { orgId, name: testId("role") },
            { orgId, name: testId("role") }
        ])
        .returning({ roleId: roles.roleId });
    grantedRole = granted.roleId;
    otherRole = other.roleId;
    await db
        .insert(roleSiteResources)
        .values({ roleId: grantedRole, siteResourceId });

    const now = Date.now();
    const [provider] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name: testId("provider"),
            niceId: testId("provider"),
            type: "custom",
            upstreamUrl: `http://${upstreamHost}:${port}`,
            authType: "none",
            capabilities: JSON.stringify(["anthropic_messages"]),
            createdAt: now,
            updatedAt: now
        })
        .returning({ providerId: aiProviders.providerId });
    await db.insert(aiModels).values({
        providerId: provider.providerId,
        modelKey: "test-model",
        name: "test-model",
        createdAt: now,
        updatedAt: now
    });
    await db.insert(siteResourceAiProviders).values({
        siteResourceId,
        providerId: provider.providerId
    });
});

after(async () => {
    upstream?.close();
    gateway?.close();
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
    if (userId) await db.delete(users).where(eq(users.userId, userId));
});

test("a machine client whose role is granted the private gateway is let through", async () => {
    const ip = "100.77.0.10";
    await insertClient(ip, null, grantedRole);
    const before = upstreamHits;
    const result = await call(ip);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(upstreamHits, before + 1);
});

test("a machine client granted the private gateway directly is let through", async () => {
    const ip = "100.77.0.14";
    const clientId = await insertClient(ip, null);
    await db.insert(clientSiteResources).values({ clientId, siteResourceId });
    const before = upstreamHits;
    const result = await call(ip);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(upstreamHits, before + 1);
});

test("a machine client with no grant gets 403 and never reaches the upstream", async () => {
    const ip = "100.77.0.18";
    await insertClient(ip, null, otherRole);
    const before = upstreamHits;
    const result = await call(ip);
    assert.equal(result.status, 403);
    assert.match(
        result.body.error.message,
        /do not have access to this inference resource/
    );
    assert.equal(upstreamHits, before);
});

test("a user-owned client the user is not granted still gets 403", async () => {
    const ip = "100.77.0.22";
    // The client's own role grant must not stand in for its owner's grant.
    await insertClient(ip, userId, grantedRole);
    const before = upstreamHits;
    const result = await call(ip);
    assert.equal(result.status, 403);
    assert.match(
        result.body.error.message,
        /do not have access to this inference resource/
    );
    assert.equal(upstreamHits, before);
});

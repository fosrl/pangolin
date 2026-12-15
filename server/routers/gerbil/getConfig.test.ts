// get-config identifies the caller by the public key in the request body, so
// it must not hand out preshared keys, or let the caller change the
// capabilities that decide who gets them, unless the caller presents the
// Gerbil shared secret.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db, exitNodes, newts, sites } from "@server/db";
import config from "@server/lib/config";
import { GERBIL_SECRET_HEADER } from "@server/lib/gerbilAuth";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getConfig } from "./getConfig";

const secret = "a-shared-secret-for-tests";
const capabilities = ["wgPresharedKey"];
// 32 bytes of base64, like a WireGuard public key
const exitNodeKey = Buffer.alloc(32, 7).toString("base64");
const siteKey = Buffer.alloc(32, 9).toString("base64");

const raw = config.getRawConfig();
const flags = raw.flags as { enable_wireguard_preshared_keys?: boolean };
const saved = {
    sharedSecret: raw.gerbil.shared_secret,
    flag: flags.enable_wireguard_preshared_keys,
    serverSecret: raw.server.secret
};

let orgId: string;
let exitNodeId: number;
let skip = false;

before(async () => {
    // createExitNode only ever serves one exit node: leave a database that
    // already has one alone
    const [existing] = await db.select().from(exitNodes).limit(1);
    if (existing) {
        skip = true;
        return;
    }

    raw.gerbil.shared_secret = secret;
    flags.enable_wireguard_preshared_keys = true;
    raw.server.secret = raw.server.secret || "a-server-secret-for-tests";

    orgId = await createTestOrg();
    [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "100.89.128.1/24",
            endpoint: "exit.test",
            publicKey: exitNodeKey,
            listenPort: 51820
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });
    const [{ siteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "psk-site",
            type: "newt",
            exitNodeId,
            pubKey: siteKey,
            exitNodeSubnet: "100.89.128.4/30"
        })
        .returning({ siteId: sites.siteId });
    await db.insert(newts).values({
        newtId: testId("newt"),
        secretHash: "x",
        dateCreated: new Date().toISOString(),
        version: "99.0.0",
        siteId
    });
});

after(async () => {
    raw.gerbil.shared_secret = saved.sharedSecret;
    flags.enable_wireguard_preshared_keys = saved.flag;
    raw.server.secret = saved.serverSecret;
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
});

async function call(header: string | undefined, body: object) {
    const req = {
        body: { publicKey: exitNodeKey, ...body },
        headers: header === undefined ? {} : { [GERBIL_SECRET_HEADER]: header }
    } as unknown as Request;
    const result: { status?: number; body?: any; error?: any } = {};
    const res = {
        status(code: number) {
            result.status = code;
            return this;
        },
        send(payload: unknown) {
            result.body = payload;
            return this;
        }
    } as unknown as Response;
    await getConfig(req, res, ((error?: unknown) => {
        result.error = error;
    }) as NextFunction);
    return result;
}

async function storedCapabilities() {
    const [row] = await db
        .select({ capabilities: exitNodes.capabilities })
        .from(exitNodes)
        .where(eq(exitNodes.exitNodeId, exitNodeId));
    return row.capabilities;
}

function sitePeer(body: any) {
    return body.peers.find((peer: any) => peer.publicKey === siteKey);
}

test("get-config without the secret gets no preshared key and cannot set capabilities", async (t) => {
    if (skip) return t.skip("database already has an exit node");
    const result = await call(undefined, { capabilities });
    assert.equal(result.status, 200);
    assert.ok(sitePeer(result.body));
    assert.equal(sitePeer(result.body).presharedKey, undefined);
    assert.equal(await storedCapabilities(), null);
});

test("get-config with a wrong secret is rejected", async (t) => {
    if (skip) return t.skip("database already has an exit node");
    const result = await call(secret + "x", { capabilities });
    assert.equal(result.status, undefined);
    assert.equal(result.error?.statusCode, 401);
    assert.equal(await storedCapabilities(), null);
});

test("get-config with the secret stores capabilities and gets preshared keys", async (t) => {
    if (skip) return t.skip("database already has an exit node");
    const result = await call(secret, { capabilities });
    assert.equal(result.status, 200);
    assert.equal(await storedCapabilities(), JSON.stringify(capabilities));
    const key = sitePeer(result.body).presharedKey;
    assert.equal(Buffer.from(key, "base64").length, 32);
});

test("get-config without the secret cannot clear capabilities or read keys afterwards", async (t) => {
    if (skip) return t.skip("database already has an exit node");
    const result = await call(undefined, {});
    assert.equal(result.status, 200);
    assert.equal(sitePeer(result.body).presharedKey, undefined);
    assert.equal(await storedCapabilities(), JSON.stringify(capabilities));
});

test("no preshared keys for gerbil tunnels when no secret is configured", async (t) => {
    if (skip) return t.skip("database already has an exit node");
    raw.gerbil.shared_secret = undefined;
    try {
        const unauthenticated = await call(undefined, { capabilities });
        assert.equal(unauthenticated.status, 200);
        assert.equal(sitePeer(unauthenticated.body).presharedKey, undefined);
        // a gerbil that sends a secret the server does not have is refused
        const withSecret = await call(secret, { capabilities });
        assert.equal(withSecret.error?.statusCode, 401);
    } finally {
        raw.gerbil.shared_secret = secret;
    }
});

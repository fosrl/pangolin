import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { certificates, db } from "@server/db";
import { inArray } from "drizzle-orm";
import config from "@server/lib/config";
import { encrypt } from "@server/lib/crypto";
import { testId } from "@test/db";
import { hybridRouter } from "./hybrid";

// Every certificate here hangs off a random test id, so nothing collides
// with real certificates in the dev database.
const id = testId("hybrid-certs");
const com = `${id}.example.com`;
const org = `${id}.example.org`;
const net = `${id}.example.net`;

const now = Math.floor(Date.now() / 1000);
const past = now - 3600;
const future = now + 3600;

const insertedDomains: string[] = [];

before(async () => {
    const secret = config.getRawConfig().server.secret!;
    const row = (
        domain: string,
        expiresAt: number | null,
        wildcard = false
    ) => ({
        domain,
        expiresAt,
        wildcard,
        status: "valid",
        certFile: encrypt("cert", secret),
        keyFile: encrypt("key", secret),
        createdAt: now,
        updatedAt: now
    });
    const rows = [
        row(`fresh.${com}`, future),
        row(`unknown.${com}`, null),
        row(`old.${com}`, past),
        row(`app.${org}`, past),
        row(org, future, true),
        row(net, past, true)
    ];
    insertedDomains.push(...rows.map((r) => r.domain));
    await db.insert(certificates).values(rows);
});

after(async () => {
    await db
        .delete(certificates)
        .where(inArray(certificates.domain, insertedDomains));
});

// Calls the GET /certificates/domains handler directly, as a remote exit
// node that already passed verifySessionRemoteExitNodeMiddleware.
async function lookup(domain: string): Promise<string[]> {
    const layer = (hybridRouter.stack as any[]).find(
        (l) => l.route?.path === "/certificates/domains"
    );
    const handler = layer.route.stack[0].handle;
    let body: any;
    const res = {
        status: () => res,
        send: (b: unknown) => ((body = b), res),
        json: (b: unknown) => ((body = b), res)
    };
    const req = {
        query: { domains: domain },
        remoteExitNode: { exitNodeId: 1 }
    };
    await handler(
        req as unknown as Request,
        res as unknown as Response,
        ((err: unknown) => {
            throw err;
        }) as NextFunction
    );
    return body.data.map((c: { domain: string }) => c.domain).sort();
}

test("returns an unexpired certificate", async () => {
    assert.deepEqual(await lookup(`fresh.${com}`), [`fresh.${com}`]);
});

test("returns a certificate with no expiry", async () => {
    assert.deepEqual(await lookup(`unknown.${com}`), [`unknown.${com}`]);
});

test("does not return an expired exact certificate", async () => {
    assert.deepEqual(await lookup(`old.${com}`), []);
});

test("returns only the wildcard when the exact certificate expired", async () => {
    assert.deepEqual(await lookup(`app.${org}`), [org]);
});

test("does not return an expired wildcard certificate", async () => {
    assert.deepEqual(await lookup(`app.${net}`), []);
});

// listAccessTokens serves both GET /org/:orgId/access-tokens and
// GET /resource/:resourceId/access-tokens. The per-resource route must list
// only that resource's tokens, and pagination.total must count the tokens the
// request lists, not the resources the caller can access.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { db, resourceAccessToken, resources } from "@server/db";
import { listAccessTokens } from "./listAccessTokens";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let orgId: string;
let resourceA: number;
let resourceB: number;

async function insertResource(name: string) {
    const [{ resourceId }] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId(name),
            name
        } as typeof resources.$inferInsert)
        .returning({ resourceId: resources.resourceId });
    return resourceId;
}

function token(resourceId: number, expiresAt: number | null) {
    return {
        accessTokenId: testId("token"),
        orgId,
        resourceId,
        tokenHash: testId("hash"),
        sessionLength: 3600,
        expiresAt,
        createdAt: Date.now()
    };
}

before(async () => {
    orgId = await createTestOrg();
    resourceA = await insertResource("a");
    resourceB = await insertResource("b");
    // Two resources without tokens, so the number of resources (4) differs
    // from the number of listed tokens (3).
    await insertResource("c");
    await insertResource("d");
    await db.insert(resourceAccessToken).values([
        token(resourceA, null),
        token(resourceA, Date.now() + 60_000),
        token(resourceA, Date.now() - 60_000), // expired, not listed
        token(resourceB, null)
    ]);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

// Called the way the integration API calls it: an org API key, no user.
async function list(params: Record<string, string>) {
    let body: any;
    const res = {
        status: () => res,
        send: (sent: unknown) => {
            body = sent;
            return res;
        }
    } as unknown as Response;
    let nextArg: unknown;
    await listAccessTokens(
        {
            params,
            query: {},
            apiKeyOrg: { orgId }
        } as unknown as Request,
        res,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );
    assert.equal(nextArg, undefined);
    return body.data;
}

test("the org route lists and counts the org's unexpired tokens", async () => {
    const data = await list({ orgId });
    assert.equal(data.accessTokens.length, 3);
    assert.equal(Number(data.pagination.total), 3);
});

test("the resource route lists only that resource's tokens", async () => {
    const data = await list({ resourceId: String(resourceB) });
    assert.deepEqual(
        data.accessTokens.map((t: { resourceId: number }) => t.resourceId),
        [resourceB]
    );
    assert.equal(Number(data.pagination.total), 1);
});

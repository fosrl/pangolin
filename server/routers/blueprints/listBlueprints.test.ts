// GET /org/:orgId/blueprints must report the org's own blueprint count as
// pagination.total, not the number of blueprints across every org.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { blueprints, db } from "@server/db";
import { listBlueprints } from "./listBlueprints";
import { createTestOrg, deleteTestOrg } from "@test/db";

let orgId: string;
let otherOrgId: string;

function blueprintRow(org: string, name: string) {
    return {
        orgId: org,
        name,
        source: "API",
        createdAt: Math.floor(Date.now() / 1000),
        succeeded: true,
        contents: "{}"
    } as typeof blueprints.$inferInsert;
}

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    await db
        .insert(blueprints)
        .values([
            blueprintRow(orgId, "first"),
            blueprintRow(orgId, "second"),
            blueprintRow(otherOrgId, "other")
        ]);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
});

test("the total counts only the org's blueprints", async () => {
    let body: any;
    const res = {
        status: () => res,
        send: (sent: unknown) => {
            body = sent;
            return res;
        }
    } as unknown as Response;
    let nextArg: unknown;

    await listBlueprints(
        {
            params: { orgId },
            query: { limit: "1", offset: "0" }
        } as unknown as Request,
        res,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );

    assert.equal(nextArg, undefined);
    assert.equal(body.data.blueprints.length, 1);
    assert.equal(Number(body.data.pagination.total), 2);
});

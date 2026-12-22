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

// GET /org/:orgId/approvals must report as pagination.total the org's
// approvals that match the request's filters, not every approval on the
// instance.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { approvals, db, users } from "@server/db";
import { listApprovals } from "./listApprovals";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let orgId: string;
let otherOrgId: string;
let userId: string;

type Row = typeof approvals.$inferInsert;

function approvalRow(
    org: string,
    decision: Row["decision"],
    type: Row["type"]
): Row {
    return {
        orgId: org,
        userId,
        decision,
        type,
        timestamp: Math.floor(Date.now() / 1000)
    };
}

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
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
    await db
        .insert(approvals)
        .values([
            approvalRow(orgId, "pending", "user_device"),
            approvalRow(orgId, "pending", "ai_app"),
            approvalRow(orgId, "approved", "ai_app"),
            approvalRow(orgId, "denied", "user_device"),
            approvalRow(otherOrgId, "pending", "user_device"),
            approvalRow(otherOrgId, "pending", "ai_app")
        ]);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
    if (userId) await db.delete(users).where(eq(users.userId, userId));
});

async function total(org: string, query: Record<string, string>) {
    let body: any;
    const res = {
        status: () => res,
        send: (sent: unknown) => {
            body = sent;
            return res;
        }
    } as unknown as Response;
    let nextArg: unknown;

    await listApprovals(
        { params: { orgId: org }, query } as unknown as Request,
        res,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );

    assert.equal(nextArg, undefined);
    return Number(body.data.pagination.total);
}

test("the total counts only the org's approvals, whatever the page size", async () => {
    assert.equal(await total(orgId, {}), 4);
    assert.equal(await total(orgId, { limit: "1" }), 4);
    assert.equal(await total(otherOrgId, {}), 2);
});

test("the total follows the state and type filters", async () => {
    assert.equal(await total(orgId, { approvalState: "pending" }), 2);
    assert.equal(await total(orgId, { approvalState: "denied" }), 1);
    assert.equal(await total(orgId, { type: "ai_app" }), 2);
    assert.equal(await total(orgId, { type: "user_device" }), 2);
    assert.equal(
        await total(orgId, { approvalState: "pending", type: "ai_app" }),
        1
    );
});

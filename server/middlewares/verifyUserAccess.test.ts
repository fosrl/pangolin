// verifyUserAccess must reject a target user who is not a member of the org
// the caller was already authorized for. Route stacks that rely on this:
//
//   GET /org/:orgId/user/:userId/login-claims
//     verifyOrgAccess -> verifyUserAccess -> ...
//   POST /user/:userId/add-role/:roleId
//     verifyRoleAccess -> verifyUserAccess -> ...
//
// The first middleware sets req.userOrg to the caller's own membership. The
// old code only looked up the target when req.userOrg was unset, so on these
// routes it never checked the target at all (GHSA-c2gw).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { inArray } from "drizzle-orm";
import { db, userOrgs, users } from "@server/db";
import { verifyUserAccess } from "./verifyUserAccess";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let callerOrg: string;
let otherOrg: string;
const callerId = testId("caller");
const peerId = testId("peer");
const outsiderId = testId("outsider");

before(async () => {
    callerOrg = await createTestOrg();
    otherOrg = await createTestOrg();
    await db.insert(users).values(
        [callerId, peerId, outsiderId].map((userId) => ({
            userId,
            username: userId,
            type: "internal",
            dateCreated: new Date().toISOString()
        }))
    );
    await db.insert(userOrgs).values([
        { userId: callerId, orgId: callerOrg },
        { userId: peerId, orgId: callerOrg },
        { userId: outsiderId, orgId: otherOrg }
    ]);
});

after(async () => {
    await db
        .delete(users)
        .where(inArray(users.userId, [callerId, peerId, outsiderId]));
    if (callerOrg) await deleteTestOrg(callerOrg);
    if (otherOrg) await deleteTestOrg(otherOrg);
});

// Runs the middleware the way it runs after verifyOrgAccess: the caller's
// membership in callerOrg is already on the request.
async function run(targetUserId: string, withCallerOrg = true) {
    const req = {
        user: { userId: callerId },
        params: { userId: targetUserId },
        body: {},
        query: {},
        userOrg: withCallerOrg
            ? { userId: callerId, orgId: callerOrg, isOwner: false }
            : undefined,
        userOrgId: withCallerOrg ? callerOrg : undefined,
        orgPolicyAllowed: true
    } as unknown as Request;
    let nextArg: any = "next not called";
    await verifyUserAccess(
        req,
        {} as Response,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );
    return { nextArg, req };
}

test("rejects a target user from another org", async () => {
    const { nextArg } = await run(outsiderId);
    assert.equal(nextArg?.status, 403);
    assert.equal(nextArg?.message, "User does not have access to this user");
});

test("rejects an unknown target user", async () => {
    const { nextArg } = await run(testId("missing"));
    assert.equal(nextArg?.status, 403);
});

test("lets a target user in the same org through", async () => {
    const { nextArg, req } = await run(peerId);
    assert.equal(nextArg, undefined);
    // the caller's membership stays on the request for later middleware
    assert.equal(req.userOrg?.userId, callerId);
});

test("rejects when no org was authorized earlier in the chain", async () => {
    const { nextArg } = await run(peerId, false);
    assert.equal(nextArg?.status, 403);
    assert.equal(
        nextArg?.message,
        "User does not have access to this organization"
    );
});

// Regenerating an invite issues a new link for the roles stored on the
// invite, not the roles in the request. A caller with inviteUser who is not
// an admin must not be able to regenerate a pending admin invite and take
// the link (GHSA-v8hp).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { db, roles, userInviteRoles, userInvites } from "@server/db";
import { inviteUser } from "./inviteUser";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let orgId: string;
let adminRoleId: number;
let memberRoleId: number;
const inviteId = testId("invite");
const email = `${testId("invitee")}@example.com`;

before(async () => {
    orgId = await createTestOrg();
    [{ roleId: adminRoleId }] = await db
        .insert(roles)
        .values({ orgId, name: "Admin", isAdmin: true })
        .returning({ roleId: roles.roleId });
    [{ roleId: memberRoleId }] = await db
        .insert(roles)
        .values({ orgId, name: "Member", isAdmin: false })
        .returning({ roleId: roles.roleId });
    await db.insert(userInvites).values({
        inviteId,
        orgId,
        email,
        expiresAt: Date.now() + 3_600_000,
        tokenHash: "not-a-real-hash"
    });
    await db.insert(userInviteRoles).values({ inviteId, roleId: adminRoleId });
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

async function regenerateAs(callerRoleId: number) {
    const req = {
        user: { userId: testId("caller"), username: "caller" },
        params: { orgId },
        body: {
            email,
            roleIds: [memberRoleId],
            validHours: 24,
            sendEmail: false,
            regenerate: true
        },
        query: {},
        userOrgRoleIds: [callerRoleId]
    } as unknown as Request;

    let status: number | undefined;
    const res = {
        status(code: number) {
            status = code;
            return this;
        },
        send() {
            return this;
        }
    } as unknown as Response;

    let nextArg: any = "next not called";
    await inviteUser(req, res, ((arg?: unknown) => {
        nextArg = arg;
    }) as NextFunction);
    return { nextArg, status };
}

test("a non-admin can't regenerate a pending admin invite", async () => {
    const { nextArg, status } = await regenerateAs(memberRoleId);
    assert.equal(status, undefined);
    assert.equal(nextArg?.status, 403);
});

test("an admin can regenerate a pending admin invite", async () => {
    const { nextArg, status } = await regenerateAs(adminRoleId);
    assert.equal(nextArg, "next not called");
    assert.equal(status, 200);
});

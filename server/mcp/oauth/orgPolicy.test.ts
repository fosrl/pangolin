import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db, orgs, sessions, userOrgRoles, userOrgs, users } from "@server/db";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import { getApiKeyOrgRows } from "@server/lib/apiKeyOrgAccess";
import {
    createTestAdminRole,
    createTestOrg,
    deleteTestOrg,
    testId
} from "@test/db";
import type { McpOAuthPrincipal } from "./provider";

/**
 * An org's security policies (required two-factor authentication, maximum
 * session length) apply to MCP tokens as the dashboard applies them. Only
 * builds that enforce org policies (Cloud, licensed Enterprise) can check
 * this; elsewhere the tests skip.
 */

const userId = testId("mcp-policy-user");
const sessionId = testId("mcp-policy-session");
let orgId: string;
let enforced = false;

const HOUR = 60 * 60 * 1000;

/** the stand-in org rows an MCP token of the user gets for the org */
async function orgRows(signIn: McpOAuthPrincipal["signIn"]) {
    const req = {
        apiKey: { apiKeyId: "mcp-oauth:test", isRoot: false },
        mcpOAuth: {
            grantId: "test",
            clientId: "test",
            clientName: null,
            userId,
            readOnly: false,
            serverAdmin: false,
            signIn,
            username: userId,
            userLabel: userId
        }
    } as unknown as Request;
    const rows = await getApiKeyOrgRows(req, orgId);
    return { allowed: rows.length > 0, error: req.mcpOrgPolicyError };
}

async function setPolicy(policy: {
    requireTwoFactor?: boolean | null;
    maxSessionLengthHours?: number | null;
}) {
    await db
        .update(orgs)
        .set({
            requireTwoFactor: null,
            maxSessionLengthHours: null,
            ...policy
        })
        .where(eq(orgs.orgId, orgId));
}

before(async () => {
    orgId = await createTestOrg();
    await db.insert(users).values({
        userId,
        username: userId,
        email: `${userId}@example.com`,
        type: "internal",
        dateCreated: new Date().toISOString(),
        twoFactorEnabled: false
    });
    const roleId = await createTestAdminRole(orgId);
    await db.insert(userOrgs).values({ userId, orgId });
    await db.insert(userOrgRoles).values({ userId, orgId, roleId });
    await db.insert(sessions).values({
        sessionId,
        userId,
        expiresAt: Date.now() + HOUR,
        issuedAt: Date.now()
    });

    // does this build enforce org policies at all?
    await setPolicy({ requireTwoFactor: true });
    const probe = await checkOrgAccessPolicy({ orgId, userId, sessionId });
    enforced = !probe.allowed;
    await setPolicy({});
});

after(async () => {
    await deleteTestOrg(orgId);
    // sessions cascade with the user
    await db.delete(users).where(eq(users.userId, userId));
});

describe("MCP tokens and org security policies", { timeout: 30_000 }, () => {
    test("required two-factor authentication refuses an admin without it", async (t) => {
        if (!enforced) return t.skip("org policies aren't enforced here");
        await setPolicy({ requireTwoFactor: true });
        try {
            const result = await orgRows({ signedInAt: Date.now() });
            assert.equal(result.allowed, false);
            assert.match(result.error ?? "", /two-factor/i);
        } finally {
            await setPolicy({});
        }
    });

    test("a grant's session length counts from when the user signed in", async (t) => {
        if (!enforced) return t.skip("org policies aren't enforced here");
        await setPolicy({ maxSessionLengthHours: 1 });
        try {
            assert.equal(
                (await orgRows({ signedInAt: Date.now() - HOUR / 2 })).allowed,
                true
            );
            const expired = await orgRows({
                signedInAt: Date.now() - 2 * HOUR
            });
            assert.equal(expired.allowed, false);
            assert.match(expired.error ?? "", /session/i);
            // a grant from before signedInAt was recorded
            assert.equal((await orgRows({ signedInAt: null })).allowed, false);
        } finally {
            await setPolicy({});
        }
    });

    test("the dashboard assistant is checked against the user's own session", async (t) => {
        if (!enforced) return t.skip("org policies aren't enforced here");
        await setPolicy({ maxSessionLengthHours: 1 });
        try {
            assert.equal((await orgRows({ sessionId })).allowed, true);
            // an ended dashboard session ends the assistant's access too
            assert.equal(
                (await orgRows({ sessionId: testId("gone") })).allowed,
                false
            );
        } finally {
            await setPolicy({});
        }
    });

    test("without policies, an admin's token gets in", async () => {
        const result = await orgRows({ signedInAt: null });
        assert.equal(result.allowed, true);
        assert.equal(result.error, undefined);
    });
});

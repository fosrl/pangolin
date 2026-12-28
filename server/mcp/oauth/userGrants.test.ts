import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import {
    db,
    mcpOAuthClients,
    mcpOAuthGrants,
    mcpOAuthTokens,
    users
} from "@server/db";
import { testId } from "@test/db";
import {
    ACCESS_TOKEN_TTL_SECONDS,
    hashToken,
    newAccessToken,
    nowSeconds
} from "./tokens";
import { verifyMcpAccessToken } from "./provider";
import { listUserMcpGrants, revokeUserMcpGrant } from "./userGrants";

/** Connected agents in a user's profile: list and revoke their grants. */

const userId = testId("grants-user");
const otherUserId = testId("grants-other");
const clientId = testId("grants-client");

/** a grant for the user with a live access token */
async function connect(forUser: string, readOnly = false) {
    const grantId = testId("grant");
    await db.insert(mcpOAuthGrants).values({
        grantId,
        clientId,
        userId: forUser,
        readOnly,
        serverAdmin: false,
        createdAt: nowSeconds()
    });
    const token = newAccessToken();
    await db.insert(mcpOAuthTokens).values({
        tokenHash: hashToken(token),
        grantId,
        type: "access",
        expiresAt: nowSeconds() + ACCESS_TOKEN_TTL_SECONDS
    });
    return { grantId, token };
}

before(async () => {
    await db.insert(users).values(
        [userId, otherUserId].map((id) => ({
            userId: id,
            username: id,
            email: `${id}@example.com`,
            type: "internal",
            dateCreated: new Date().toISOString()
        }))
    );
    await db.insert(mcpOAuthClients).values({
        clientId,
        clientName: "Test agent",
        metadata: "{}",
        createdAt: nowSeconds()
    });
});

after(async () => {
    // grants and tokens cascade with the client and the users
    await db
        .delete(mcpOAuthClients)
        .where(eq(mcpOAuthClients.clientId, clientId));
    await db.delete(users).where(inArray(users.userId, [userId, otherUserId]));
});

describe("connected agents", { timeout: 30_000 }, () => {
    test("lists only the user's own agents, with their access", async () => {
        const mine = await connect(userId, true);
        const theirs = await connect(otherUserId);

        const grants = await listUserMcpGrants(userId);
        const ids = grants.map((g) => g.grantId);
        assert.ok(ids.includes(mine.grantId));
        assert.ok(!ids.includes(theirs.grantId));
        const listed = grants.find((g) => g.grantId === mine.grantId)!;
        assert.equal(listed.clientName, "Test agent");
        assert.equal(listed.readOnly, true);
        assert.equal(listed.serverAdmin, false);
    });

    test("revoking ends the agent's access right away", async () => {
        const { grantId, token } = await connect(userId);
        assert.ok(await verifyMcpAccessToken(token));

        assert.equal(await revokeUserMcpGrant(userId, grantId), true);
        assert.equal(await verifyMcpAccessToken(token), undefined);
        const left = await db
            .select()
            .from(mcpOAuthTokens)
            .where(eq(mcpOAuthTokens.grantId, grantId));
        assert.equal(left.length, 0);
        // already gone
        assert.equal(await revokeUserMcpGrant(userId, grantId), false);
    });

    test("last used moves when the agent works, at most once a minute", async () => {
        const { grantId, token } = await connect(userId);
        const lastUsed = async () =>
            (await listUserMcpGrants(userId)).find(
                (g) => g.grantId === grantId
            )!.lastUsedAt;
        const setLastUsed = (lastUsedAt: number) =>
            db
                .update(mcpOAuthGrants)
                .set({ lastUsedAt })
                .where(eq(mcpOAuthGrants.grantId, grantId));

        // a tool call checks its token: two minutes ago becomes now
        await setLastUsed(nowSeconds() - 120);
        await verifyMcpAccessToken(token);
        assert.ok((await lastUsed())! >= nowSeconds() - 2);

        // used a few seconds ago: not written again
        const recent = nowSeconds() - 10;
        await setLastUsed(recent);
        await verifyMcpAccessToken(token);
        assert.equal(await lastUsed(), recent);
    });

    test("a user can't revoke another user's agent", async () => {
        const { grantId, token } = await connect(otherUserId);
        assert.equal(await revokeUserMcpGrant(userId, grantId), false);
        assert.ok(await verifyMcpAccessToken(token));
    });
});

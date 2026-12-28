import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
    db,
    mcpOAuthClients,
    mcpOAuthGrants,
    mcpOAuthTokens,
    roleActions,
    roles,
    userActions,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";
import { ActionsEnum } from "@server/auth/actions";
import {
    ACCESS_TOKEN_TTL_SECONDS,
    hashToken,
    newAccessToken,
    nowSeconds
} from "@server/mcp/oauth/tokens";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { authenticateMcpAccessToken } from "./verifyApiKey";
import { verifyApiKeyOrgAccess } from "./verifyApiKeyOrgAccess";
import { verifyApiKeyHasAction } from "./verifyApiKeyHasAction";
import { verifyApiKeyIsRoot } from "./verifyApiKeyIsRoot";
import { verifyApiKeyCanSetUserOrgRoles } from "./verifyApiKeyCanSetUserOrgRoles";

/**
 * An MCP client signed in as a user is checked for each action exactly like
 * the dashboard checks that user: the actions of their roles in the org and
 * the ones given to them directly, not "admins can do anything".
 */

const userId = testId("mcp-actions-user");
const clientId = testId("mcp-actions-client");
let orgId: string;
let adminRoleId: number;

/** a request signed in with a new MCP OAuth token for the user */
async function signedIn(): Promise<Request> {
    const grantId = testId("grant");
    await db.insert(mcpOAuthGrants).values({
        grantId,
        clientId,
        userId,
        readOnly: false,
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
    const req = {
        headers: {},
        method: "GET",
        params: { orgId }
    } as unknown as Request;
    assert.equal(await authenticateMcpAccessToken(req, token), true);
    return req;
}

/** runs a middleware: undefined when it lets the request through */
function run(
    middleware: (req: Request, res: Response, next: NextFunction) => unknown,
    req: Request
): Promise<any> {
    return new Promise((resolve) => {
        void middleware(
            req,
            {} as Response,
            ((err?: unknown) => resolve(err)) as NextFunction
        );
    });
}

/** the org access check, then the action check, as the routes chain them */
async function allowed(action: ActionsEnum): Promise<boolean> {
    const req = await signedIn();
    assert.equal(await run(verifyApiKeyOrgAccess, req), undefined);
    const err = await run(verifyApiKeyHasAction(action), req);
    if (err) assert.equal(err.status, 403);
    return !err;
}

async function setRoleAction(actionId: ActionsEnum, on: boolean) {
    await db
        .delete(roleActions)
        .where(
            and(
                eq(roleActions.roleId, adminRoleId),
                eq(roleActions.actionId, actionId)
            )
        );
    if (on) {
        await db
            .insert(roleActions)
            .values({ roleId: adminRoleId, actionId, orgId });
    }
}

before(async () => {
    orgId = await createTestOrg();
    await db.insert(users).values({
        userId,
        username: userId,
        email: `${userId}@example.com`,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    const [role] = await db
        .insert(roles)
        .values({ orgId, isAdmin: true, name: "Admin" })
        .returning({ roleId: roles.roleId });
    adminRoleId = role.roleId;
    await db.insert(userOrgs).values({ userId, orgId });
    await db
        .insert(userOrgRoles)
        .values({ userId, orgId, roleId: adminRoleId });
    // the admin role holds every action but these, which tests turn on
    await db.insert(roleActions).values(
        Object.values(ActionsEnum)
            .filter(
                (a) =>
                    a !== ActionsEnum.deleteSite &&
                    a !== ActionsEnum.setUserOrgRoles &&
                    a !== ActionsEnum.addUserRole &&
                    a !== ActionsEnum.removeUserRole
            )
            .map((actionId) => ({ roleId: adminRoleId, actionId, orgId }))
    );
    await db.insert(mcpOAuthClients).values({
        clientId,
        clientName: "Test MCP client",
        metadata: "{}",
        createdAt: nowSeconds()
    });
});

after(async () => {
    // roles, memberships and actions cascade with the org; grants and
    // tokens with the client
    await deleteTestOrg(orgId);
    await db
        .delete(mcpOAuthClients)
        .where(eq(mcpOAuthClients.clientId, clientId));
    await db.delete(users).where(inArray(users.userId, [userId]));
});

describe("MCP user action checks", { timeout: 30_000 }, () => {
    test("an action the user's role holds is allowed", async () => {
        assert.equal(await allowed(ActionsEnum.getSite), true);
    });

    test("an action missing from the admin role is refused, as in the dashboard", async () => {
        assert.equal(await allowed(ActionsEnum.deleteSite), false);

        await setRoleAction(ActionsEnum.deleteSite, true);
        assert.equal(await allowed(ActionsEnum.deleteSite), true);

        // taken away again: refused on the next call
        await setRoleAction(ActionsEnum.deleteSite, false);
        assert.equal(await allowed(ActionsEnum.deleteSite), false);
    });

    test("an action given to the user directly is allowed", async () => {
        await db.insert(userActions).values({
            userId,
            actionId: ActionsEnum.deleteSite,
            orgId
        });
        try {
            assert.equal(await allowed(ActionsEnum.deleteSite), true);
        } finally {
            await db
                .delete(userActions)
                .where(
                    and(
                        eq(userActions.userId, userId),
                        eq(userActions.orgId, orgId)
                    )
                );
        }
    });

    test("setting a user's roles needs the role actions too", async () => {
        const check = async () => {
            const req = await signedIn();
            assert.equal(await run(verifyApiKeyOrgAccess, req), undefined);
            return !(await run(verifyApiKeyCanSetUserOrgRoles(), req));
        };
        assert.equal(await check(), false);

        await setRoleAction(ActionsEnum.addUserRole, true);
        await setRoleAction(ActionsEnum.removeUserRole, true);
        try {
            assert.equal(await check(), true);
        } finally {
            await setRoleAction(ActionsEnum.addUserRole, false);
            await setRoleAction(ActionsEnum.removeUserRole, false);
        }
    });

    test("without an org or a server-level check, the action is refused", async () => {
        const req = await signedIn();
        const err = await run(verifyApiKeyHasAction(ActionsEnum.getSite), req);
        assert.equal(err?.status, 403);

        // not a server admin: the root check refuses it before anything else
        assert.equal((await run(verifyApiKeyIsRoot, req))?.status, 403);
    });
});

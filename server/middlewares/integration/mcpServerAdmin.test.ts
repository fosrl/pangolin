import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { eq, inArray } from "drizzle-orm";
import {
    db,
    mcpOAuthClients,
    mcpOAuthGrants,
    mcpOAuthTokens,
    orgs,
    userOrgs,
    users
} from "@server/db";
import config from "@server/lib/config";
import { createOrg } from "@server/routers/org/createOrg";
import {
    ACCESS_TOKEN_TTL_SECONDS,
    hashToken,
    newAccessToken,
    nowSeconds
} from "@server/mcp/oauth/tokens";
import { testId } from "@test/db";
import { authenticateMcpAccessToken } from "./verifyApiKey";
import { verifyApiKeyIsRoot } from "./verifyApiKeyIsRoot";
import { verifyApiKeyCanCreateOrg } from "./verifyApiKeyCanCreateOrg";
import { verifyApiKeyNotMcp } from "./verifyApiKeyNotMcp";
import { NOT_FOR_MCP, operationKey } from "@server/mcp/operations";

/**
 * Server admin access over MCP OAuth: the root-only routes work for a server
 * admin who allowed it, checked live on every request, and creating an
 * organization works for signed-in users under the dashboard's rules.
 */

const serverAdminId = testId("mcp-sa");
const userId = testId("mcp-user");
const clientId = testId("mcp-client");
const createdOrgIds: string[] = [];

/** a grant and an access token for it */
async function accessToken(
    forUser: string,
    serverAdmin: boolean
): Promise<string> {
    const grantId = testId("grant");
    await db.insert(mcpOAuthGrants).values({
        grantId,
        clientId,
        userId: forUser,
        readOnly: false,
        serverAdmin,
        createdAt: nowSeconds()
    });
    const token = newAccessToken();
    await db.insert(mcpOAuthTokens).values({
        tokenHash: hashToken(token),
        grantId,
        type: "access",
        expiresAt: nowSeconds() + ACCESS_TOKEN_TTL_SECONDS
    });
    return token;
}

/** a request signed in with the token, as the integration API sees it */
async function signedIn(token: string): Promise<Request> {
    const req = { headers: {}, method: "POST" } as unknown as Request;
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

async function createOrgAs(req: Request, orgId: string) {
    const { orgs: orgConfig } = config.getRawConfig();
    req.body = {
        orgId,
        name: orgId,
        subnet: orgConfig.subnet_group,
        utilitySubnet: orgConfig.utility_subnet_group
    };
    createdOrgIds.push(orgId);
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
    let nextArg: any;
    await createOrg(req, res, ((arg?: unknown) => {
        nextArg = arg;
    }) as NextFunction);
    return { status, error: nextArg };
}

/** runs fn with flags.disable_user_create_org set, then restores it */
async function withCreateOrgFlag<T>(value: boolean, fn: () => Promise<T>) {
    const raw = config.getRawConfig();
    const flags = (raw.flags ??= {} as NonNullable<typeof raw.flags>);
    const before = flags.disable_user_create_org;
    flags.disable_user_create_org = value;
    try {
        return await fn();
    } finally {
        flags.disable_user_create_org = before;
    }
}

before(async () => {
    await db.insert(users).values(
        [serverAdminId, userId].map((id) => ({
            userId: id,
            username: id,
            email: `${id}@example.com`,
            type: "internal",
            dateCreated: new Date().toISOString(),
            serverAdmin: id === serverAdminId
        }))
    );
    await db.insert(mcpOAuthClients).values({
        clientId,
        clientName: "Test MCP client",
        metadata: "{}",
        createdAt: nowSeconds()
    });
});

after(async () => {
    if (createdOrgIds.length) {
        await db.delete(orgs).where(inArray(orgs.orgId, createdOrgIds));
    }
    // grants and tokens cascade
    await db
        .delete(mcpOAuthClients)
        .where(eq(mcpOAuthClients.clientId, clientId));
    await db
        .delete(users)
        .where(inArray(users.userId, [serverAdminId, userId]));
});

describe("MCP server admin access", { timeout: 30_000 }, () => {
    test("a server admin who allowed it passes the root check", async () => {
        const req = await signedIn(await accessToken(serverAdminId, true));
        assert.equal(req.mcpOAuth?.serverAdmin, true);
        assert.equal(req.apiKey?.isRoot, false);
        assert.equal(await run(verifyApiKeyIsRoot, req), undefined);
    });

    test("creating a user session is refused to MCP, even for a server admin", async () => {
        const req = await signedIn(await accessToken(serverAdminId, true));
        // a server admin's grant passes the root check...
        assert.equal(await run(verifyApiKeyIsRoot, req), undefined);
        // ...but the session route also refuses every MCP client
        const err = await run(verifyApiKeyNotMcp, req);
        assert.equal(err?.status, 403);
        assert.ok(
            NOT_FOR_MCP.has(operationKey("POST", "/user/{userId}/session"))
        );

        // a real API key is let through
        const keyReq = {
            apiKey: { apiKeyId: "k", isRoot: true }
        } as unknown as Request;
        assert.equal(await run(verifyApiKeyNotMcp, keyReq), undefined);
    });

    test("without server admin access, root routes are refused", async () => {
        // a server admin who didn't allow it
        const notAllowed = await signedIn(
            await accessToken(serverAdminId, false)
        );
        assert.equal(notAllowed.mcpOAuth?.serverAdmin, false);
        assert.equal((await run(verifyApiKeyIsRoot, notAllowed))?.status, 403);

        // a grant that says so, for someone who isn't a server admin
        const notServerAdmin = await signedIn(await accessToken(userId, true));
        assert.equal(notServerAdmin.mcpOAuth?.serverAdmin, false);
        assert.equal(
            (await run(verifyApiKeyIsRoot, notServerAdmin))?.status,
            403
        );
    });

    test("losing server admin takes effect on the next request", async () => {
        const token = await accessToken(serverAdminId, true);
        assert.equal((await signedIn(token)).mcpOAuth?.serverAdmin, true);
        await db
            .update(users)
            .set({ serverAdmin: false })
            .where(eq(users.userId, serverAdminId));
        try {
            const req = await signedIn(token);
            assert.equal(req.mcpOAuth?.serverAdmin, false);
            assert.equal((await run(verifyApiKeyIsRoot, req))?.status, 403);
        } finally {
            await db
                .update(users)
                .set({ serverAdmin: true })
                .where(eq(users.userId, serverAdminId));
        }
    });

    test("signed-in users and root keys may create orgs, org keys may not", async () => {
        const user = await signedIn(await accessToken(userId, false));
        assert.equal(await run(verifyApiKeyCanCreateOrg, user), undefined);

        const rootKey = { apiKey: { isRoot: true } } as unknown as Request;
        assert.equal(await run(verifyApiKeyCanCreateOrg, rootKey), undefined);

        const orgKey = { apiKey: { isRoot: false } } as unknown as Request;
        assert.equal(
            (await run(verifyApiKeyCanCreateOrg, orgKey))?.status,
            403
        );
    });

    test("an org created over MCP belongs to the signed-in user", async () => {
        const req = await signedIn(await accessToken(userId, false));
        const orgId = testId("org");
        const { status, error } = await withCreateOrgFlag(false, () =>
            createOrgAs(req, orgId)
        );
        assert.equal(error, undefined);
        assert.equal(status, 201);
        const members = await db
            .select()
            .from(userOrgs)
            .where(eq(userOrgs.orgId, orgId));
        assert.deepEqual(
            members.map((m) => ({ userId: m.userId, isOwner: m.isOwner })),
            [{ userId, isOwner: true }]
        );
    });

    test("disable_user_create_org applies to MCP users as in the dashboard", async () => {
        const user = await signedIn(await accessToken(userId, false));
        const refused = await withCreateOrgFlag(true, () =>
            createOrgAs(user, testId("org"))
        );
        assert.equal(refused.error?.status, 403);

        // server admins still can, whether or not they allowed server
        // admin access: it's the user's own right, as in the dashboard
        const admin = await signedIn(await accessToken(serverAdminId, false));
        const orgId = testId("org");
        const allowed = await withCreateOrgFlag(true, () =>
            createOrgAs(admin, orgId)
        );
        assert.equal(allowed.error, undefined);
        assert.equal(allowed.status, 201);
        const [owner] = await db
            .select()
            .from(userOrgs)
            .where(eq(userOrgs.orgId, orgId));
        assert.equal(owner.userId, serverAdminId);
    });
});

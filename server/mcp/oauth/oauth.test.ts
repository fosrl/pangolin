import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { eq, inArray } from "drizzle-orm";
import {
    db,
    mcpOAuthClients,
    mcpOAuthGrants,
    roles,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { createMcpOAuthRouter } from "./router";
import {
    approveMcpAuthorizationRequest,
    denyMcpAuthorizationRequest,
    getMcpAuthorizationRequest
} from "./consent";
import { verifyMcpAccessToken } from "./provider";

/**
 * MCP OAuth end to end over HTTP: registration, authorize, consent (called
 * directly, as the dashboard route does), code exchange with PKCE, refresh
 * rotation and revocation, against the dev database.
 */

let server: Server;
let baseUrl: string;
let orgId: string;
const adminId = testId("mcp-admin");
const memberId = testId("mcp-member");
// a server admin who isn't admin of any org
const serverAdminId = testId("mcp-server-admin");
const clientIds: string[] = [];
const redirectUri = "http://127.0.0.1:33418/callback";

function pkce() {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    return { verifier, challenge };
}

async function register(body: Record<string, unknown> = {}) {
    const res = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            client_name: "Test MCP client",
            redirect_uris: [redirectUri],
            token_endpoint_auth_method: "none",
            ...body
        })
    });
    assert.equal(res.status, 201, await res.clone().text());
    const client = await res.json();
    clientIds.push(client.client_id);
    return client;
}

/** Starts an authorization and returns the consent request id. */
async function authorize(
    clientId: string,
    challenge: string,
    extra: Record<string, string> = {}
): Promise<{ requestId?: string; location: URL }> {
    const params = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "xyz",
        ...extra
    });
    const res = await fetch(`${baseUrl}/oauth/authorize?${params}`, {
        redirect: "manual"
    });
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get("location")!);
    const match = location.pathname.match(/^\/auth\/mcp\/authorize\/(.+)$/);
    return { requestId: match?.[1], location };
}

async function token(body: Record<string, string>) {
    const res = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body)
    });
    return { status: res.status, json: await res.json() };
}

/** Registers, authorizes and approves; returns a fresh code to exchange. */
async function approvedCode(
    options: {
        readOnly?: boolean;
        scope?: string;
        userId?: string;
        serverAdmin?: boolean;
    } = {}
) {
    const client = await register();
    const { verifier, challenge } = pkce();
    const { requestId } = await authorize(
        client.client_id,
        challenge,
        options.scope ? { scope: options.scope } : {}
    );
    const { redirectUrl } = await approveMcpAuthorizationRequest(
        requestId!,
        options.userId ?? adminId,
        {
            readOnly: options.readOnly ?? false,
            serverAdmin: options.serverAdmin ?? false
        }
    );
    const code = new URL(redirectUrl).searchParams.get("code")!;
    return { client, verifier, code, redirectUrl };
}

before(async () => {
    orgId = await createTestOrg();
    await db.insert(users).values(
        [adminId, memberId, serverAdminId].map((userId) => ({
            userId,
            username: userId,
            type: "internal",
            dateCreated: new Date().toISOString(),
            serverAdmin: userId === serverAdminId
        }))
    );
    await db.insert(userOrgs).values([
        { userId: adminId, orgId },
        { userId: memberId, orgId }
    ]);
    const [admin] = await db
        .insert(roles)
        .values({ orgId, name: "Admin", isAdmin: true })
        .returning({ roleId: roles.roleId });
    const [member] = await db
        .insert(roles)
        .values({ orgId, name: "Member", isAdmin: false })
        .returning({ roleId: roles.roleId });
    await db.insert(userOrgRoles).values([
        { userId: adminId, orgId, roleId: admin.roleId },
        { userId: memberId, orgId, roleId: member.roleId }
    ]);

    const app = express();
    app.use("/oauth", createMcpOAuthRouter());
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    await new Promise((resolve) => server?.close(resolve));
    if (clientIds.length) {
        await db
            .delete(mcpOAuthClients)
            .where(inArray(mcpOAuthClients.clientId, clientIds));
    }
    await db
        .delete(users)
        .where(inArray(users.userId, [adminId, memberId, serverAdminId]));
    if (orgId) await deleteTestOrg(orgId);
});

describe("MCP OAuth", { timeout: 30_000 }, () => {
    test("registration makes every client public", async () => {
        const client = await register({
            token_endpoint_auth_method: "client_secret_post"
        });
        assert.equal(client.client_secret, undefined);
        assert.equal(client.token_endpoint_auth_method, "none");
    });

    test("an admin approves and the client gets tokens acting as them", async () => {
        const client = await register();
        const { verifier, challenge } = pkce();
        const { requestId } = await authorize(client.client_id, challenge);
        assert.ok(requestId);

        const details = await getMcpAuthorizationRequest(requestId, adminId);
        assert.equal(details.clientName, "Test MCP client");
        assert.equal(details.redirectHost, "127.0.0.1:33418");
        assert.equal(details.readOnlyRequested, false);
        assert.deepEqual(
            details.adminOrgs.map((o) => o.orgId),
            [orgId]
        );

        const { redirectUrl } = await approveMcpAuthorizationRequest(
            requestId,
            adminId,
            { readOnly: false }
        );
        const back = new URL(redirectUrl);
        assert.equal(back.origin + back.pathname, redirectUri);
        assert.equal(back.searchParams.get("state"), "xyz");

        const { status, json } = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code: back.searchParams.get("code")!,
            code_verifier: verifier,
            redirect_uri: redirectUri
        });
        assert.equal(status, 200, JSON.stringify(json));
        assert.equal(json.token_type, "Bearer");
        assert.equal(json.expires_in, 3600);
        assert.equal(json.scope, "mcp");

        const principal = await verifyMcpAccessToken(json.access_token);
        assert.equal(principal?.userId, adminId);
        assert.equal(principal?.clientId, client.client_id);
        assert.equal(principal?.readOnly, false);

        // the consent request is used up
        await assert.rejects(
            approveMcpAuthorizationRequest(requestId, adminId, {
                readOnly: false
            })
        );
    });

    test("the code needs the PKCE verifier and works once", async () => {
        const { client, verifier, code } = await approvedCode();
        const wrong = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: pkce().verifier
        });
        assert.equal(wrong.status, 400);
        assert.equal(wrong.json.error, "invalid_grant");

        const first = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(first.status, 200);

        const again = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(again.status, 400);
        assert.equal(again.json.error, "invalid_grant");
    });

    test("another client can't redeem the code", async () => {
        const { verifier, code } = await approvedCode();
        const other = await register();
        const res = await token({
            grant_type: "authorization_code",
            client_id: other.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(res.status, 400);
    });

    test("refresh tokens rotate, and replaying one revokes the authorization", async () => {
        const { client, verifier, code } = await approvedCode();
        const issued = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });

        const refreshed = await token({
            grant_type: "refresh_token",
            client_id: client.client_id,
            refresh_token: issued.json.refresh_token
        });
        assert.equal(refreshed.status, 200);
        assert.notEqual(
            refreshed.json.refresh_token,
            issued.json.refresh_token
        );
        assert.ok(await verifyMcpAccessToken(refreshed.json.access_token));

        const replay = await token({
            grant_type: "refresh_token",
            client_id: client.client_id,
            refresh_token: issued.json.refresh_token
        });
        assert.equal(replay.status, 400);
        assert.equal(replay.json.error, "invalid_grant");
        assert.equal(
            await verifyMcpAccessToken(refreshed.json.access_token),
            undefined
        );
    });

    test("revoking the refresh token ends the authorization", async () => {
        const { client, verifier, code } = await approvedCode();
        const issued = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });
        const res = await fetch(`${baseUrl}/oauth/revoke`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: client.client_id,
                token: issued.json.refresh_token
            })
        });
        assert.equal(res.status, 200);
        assert.equal(
            await verifyMcpAccessToken(issued.json.access_token),
            undefined
        );
        const grants = await db
            .select()
            .from(mcpOAuthGrants)
            .where(eq(mcpOAuthGrants.clientId, client.client_id));
        assert.equal(grants.length, 0);
    });

    test("denying sends access_denied back to the client", async () => {
        const client = await register();
        const { requestId } = await authorize(
            client.client_id,
            pkce().challenge
        );
        const { redirectUrl } = await denyMcpAuthorizationRequest(requestId!);
        const back = new URL(redirectUrl);
        assert.equal(back.searchParams.get("error"), "access_denied");
        assert.equal(back.searchParams.get("state"), "xyz");
    });

    test("users who aren't admin anywhere can't approve", async () => {
        const client = await register();
        const { requestId } = await authorize(
            client.client_id,
            pkce().challenge
        );
        const details = await getMcpAuthorizationRequest(requestId!, memberId);
        assert.deepEqual(details.adminOrgs, []);
        await assert.rejects(
            approveMcpAuthorizationRequest(requestId!, memberId, {
                readOnly: false
            }),
            /Only organization admins/
        );
    });

    test("read-only authorizations stay read-only", async () => {
        const { client, verifier, code } = await approvedCode({
            readOnly: true
        });
        const issued = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(issued.json.scope, "mcp:read");
        const principal = await verifyMcpAccessToken(issued.json.access_token);
        assert.equal(principal?.readOnly, true);

        const widened = await token({
            grant_type: "refresh_token",
            client_id: client.client_id,
            refresh_token: issued.json.refresh_token,
            scope: "mcp"
        });
        assert.equal(widened.status, 400);
        assert.equal(widened.json.error, "invalid_scope");
    });

    test("a client asking only for mcp:read can't be given full access", async () => {
        const client = await register();
        const { requestId } = await authorize(
            client.client_id,
            pkce().challenge,
            { scope: "mcp:read" }
        );
        const details = await getMcpAuthorizationRequest(requestId!, adminId);
        assert.equal(details.readOnlyRequested, true);
        const { redirectUrl } = await approveMcpAuthorizationRequest(
            requestId!,
            adminId,
            { readOnly: false }
        );
        assert.ok(new URL(redirectUrl).searchParams.get("code"));
        const [grant] = await db
            .select()
            .from(mcpOAuthGrants)
            .where(eq(mcpOAuthGrants.clientId, client.client_id));
        assert.equal(grant.readOnly, true);
    });

    test("only server admins can allow server admin access", async () => {
        const client = await register();
        const { requestId } = await authorize(
            client.client_id,
            pkce().challenge
        );
        const details = await getMcpAuthorizationRequest(requestId!, adminId);
        assert.equal(details.serverAdmin, false);
        await assert.rejects(
            approveMcpAuthorizationRequest(requestId!, adminId, {
                readOnly: false,
                serverAdmin: true
            }),
            /Only server admins/
        );

        // an org admin who doesn't ask for it gets a grant without it
        const { client: plain, verifier, code } = await approvedCode();
        const issued = await token({
            grant_type: "authorization_code",
            client_id: plain.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(issued.json.scope, "mcp");
        const principal = await verifyMcpAccessToken(issued.json.access_token);
        assert.equal(principal?.serverAdmin, false);

        // and can't add it with a refresh
        const widened = await token({
            grant_type: "refresh_token",
            client_id: plain.client_id,
            refresh_token: issued.json.refresh_token,
            scope: "mcp mcp:server-admin"
        });
        assert.equal(widened.status, 400);
        assert.equal(widened.json.error, "invalid_scope");
    });

    test("a server admin without an org connects only with server admin access", async () => {
        const client = await register();
        const { requestId } = await authorize(
            client.client_id,
            pkce().challenge
        );
        const details = await getMcpAuthorizationRequest(
            requestId!,
            serverAdminId
        );
        assert.equal(details.serverAdmin, true);
        assert.deepEqual(details.adminOrgs, []);
        await assert.rejects(
            approveMcpAuthorizationRequest(requestId!, serverAdminId, {
                readOnly: false
            }),
            /allow server admin access/
        );

        const {
            client: granted,
            verifier,
            code
        } = await approvedCode({
            userId: serverAdminId,
            serverAdmin: true
        });
        const issued = await token({
            grant_type: "authorization_code",
            client_id: granted.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(issued.status, 200);
        assert.equal(issued.json.scope, "mcp mcp:server-admin");
        const principal = await verifyMcpAccessToken(issued.json.access_token);
        assert.equal(principal?.userId, serverAdminId);
        assert.equal(principal?.serverAdmin, true);

        // refreshing keeps it
        const refreshed = await token({
            grant_type: "refresh_token",
            client_id: granted.client_id,
            refresh_token: issued.json.refresh_token
        });
        assert.equal(refreshed.json.scope, "mcp mcp:server-admin");
    });

    test("read-only server admin access says so in its scope", async () => {
        const { client, verifier, code } = await approvedCode({
            userId: serverAdminId,
            serverAdmin: true,
            readOnly: true
        });
        const issued = await token({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            code_verifier: verifier
        });
        assert.equal(issued.json.scope, "mcp:read mcp:server-admin");
    });

    test("unknown scopes and foreign resources are refused", async () => {
        const client = await register();
        const scoped = await authorize(client.client_id, pkce().challenge, {
            scope: "admin"
        });
        assert.equal(scoped.requestId, undefined);
        assert.equal(
            scoped.location.searchParams.get("error"),
            "invalid_scope"
        );

        const foreign = await authorize(client.client_id, pkce().challenge, {
            resource: "https://elsewhere.example.com/mcp"
        });
        assert.equal(foreign.requestId, undefined);
        assert.equal(
            foreign.location.searchParams.get("error"),
            "invalid_target"
        );
    });
});

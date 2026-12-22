import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { authenticated } from "#dynamic/routers/integration";
import {
    aiGuardrails,
    db,
    mcpOAuthClients,
    roles,
    sites,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";
import { errorHandlerMiddleware } from "@server/middlewares";
import {
    createTestAdminRole,
    createTestOrg,
    deleteTestOrg,
    testId
} from "@test/db";
import { createMcpRouter } from "./index";
import { approveMcpAuthorizationRequest } from "./oauth/consent";
import { clientsStore, mcpOAuthProvider } from "./oauth/provider";

/**
 * The MCP endpoint with an OAuth token instead of an API key: the token acts
 * as its user in the orgs where the user is admin, only through MCP.
 */

let server: Server;
let baseUrl: string;
let orgId: string;
let otherOrgId: string;
let adminRoleId: number;
const userId = testId("mcp-oauth-user");
const clientIds: string[] = [];

/** A token for the test user, as if they approved a client. */
async function issueToken(readOnly = false): Promise<string> {
    const client = (await clientsStore.registerClient!({
        client_id: randomUUID(),
        client_name: "MCP OAuth test",
        redirect_uris: ["http://127.0.0.1:1/cb"]
    } as OAuthClientInformationFull)) as OAuthClientInformationFull;
    clientIds.push(client.client_id);

    let location = "";
    await mcpOAuthProvider.authorize(
        client,
        { codeChallenge: "c", redirectUri: "http://127.0.0.1:1/cb" },
        { redirect: (_status: number, url: string) => (location = url) } as any
    );
    const requestId = location.split("/").pop()!;
    const { redirectUrl } = await approveMcpAuthorizationRequest(
        requestId,
        userId,
        { readOnly }
    );
    const code = new URL(redirectUrl).searchParams.get("code")!;
    const tokens = await mcpOAuthProvider.exchangeAuthorizationCode(
        client,
        code
    );
    return tokens.access_token;
}

async function connect(token: string, query = "") {
    const client = new Client({ name: "mcp-oauth-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
        new URL(`${baseUrl}/v1/mcp${query}`),
        { requestInit: { headers: { authorization: `Bearer ${token}` } } }
    );
    await client.connect(transport);
    return client;
}

function text(result: any): string {
    return result.content.map((c: any) => c.text).join("\n");
}

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    await db.insert(sites).values({
        orgId: otherOrgId,
        niceId: "other-site",
        name: "Other site",
        type: "newt"
    });
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    // admin of orgId, plain member of otherOrgId
    await db.insert(userOrgs).values([
        { userId, orgId },
        { userId, orgId: otherOrgId }
    ]);
    adminRoleId = await createTestAdminRole(orgId);
    const [member] = await db
        .insert(roles)
        .values({ orgId: otherOrgId, name: "Member", isAdmin: false })
        .returning({ roleId: roles.roleId });
    await db.insert(userOrgRoles).values([
        { userId, orgId, roleId: adminRoleId },
        { userId, orgId: otherOrgId, roleId: member.roleId }
    ]);

    const app = express();
    app.use(express.json());
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app.use(
        "/v1",
        createMcpRouter({
            integrationRouter: authenticated,
            apiBaseUrl: `${baseUrl}/v1`,
            docsTools: false
        })
    );
    app.use("/v1", authenticated);
    app.use(errorHandlerMiddleware);
});

after(async () => {
    await new Promise((resolve) => server?.close(resolve));
    if (clientIds.length) {
        await db
            .delete(mcpOAuthClients)
            .where(inArray(mcpOAuthClients.clientId, clientIds));
    }
    await db.delete(users).where(eq(users.userId, userId));
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
});

describe("MCP endpoint with OAuth", { timeout: 60_000 }, () => {
    test("a 401 tells the client where to sign in", async () => {
        const res = await fetch(`${baseUrl}/v1/mcp`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream"
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/list"
            })
        });
        assert.equal(res.status, 401);
        assert.match(
            res.headers.get("www-authenticate") ?? "",
            /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/v1\/mcp"/
        );

        const bad = await fetch(`${baseUrl}/v1/mcp`, {
            method: "POST",
            headers: { authorization: "Bearer pmcp_at_nope" }
        });
        assert.equal(bad.status, 401);
        assert.match(
            bad.headers.get("www-authenticate") ?? "",
            /error="invalid_token"/
        );
    });

    test("the token acts as the user in the orgs where they're admin", async () => {
        const client = await connect(await issueToken());
        const ctx = JSON.parse(
            text(await client.callTool({ name: "get_context", arguments: {} }))
        );
        assert.deepEqual(ctx.signedInUser.orgIds, [orgId]);
        assert.equal(ctx.apiKey, undefined);

        const created = await client.callTool({
            name: "create_role",
            arguments: { orgId, name: testId("role") }
        });
        assert.equal(created.isError, undefined, text(created));

        // a member, not admin, of the other org
        const other = await client.callTool({
            name: "list_sites",
            arguments: { orgId: otherOrgId }
        });
        assert.equal(other.isError, true);
        assert.match(text(other), /403/);
        await client.close();
    });

    test("an org where the user becomes admin later is reachable without signing in again", async () => {
        const token = await issueToken();
        const laterOrgId = await createTestOrg();
        try {
            const roleId = await createTestAdminRole(laterOrgId);
            await db.insert(userOrgs).values({ userId, orgId: laterOrgId });
            await db
                .insert(userOrgRoles)
                .values({ userId, orgId: laterOrgId, roleId });

            const client = await connect(token);
            const listed = JSON.parse(
                text(
                    await client.callTool({ name: "list_orgs", arguments: {} })
                )
            );
            assert.ok(
                listed.orgs.some((o: any) => o.orgId === laterOrgId),
                text({ content: [{ text: JSON.stringify(listed) }] })
            );
            const sitesResult = await client.callTool({
                name: "list_sites",
                arguments: { orgId: laterOrgId }
            });
            assert.equal(sitesResult.isError, undefined, text(sitesResult));
            await client.close();
        } finally {
            await deleteTestOrg(laterOrgId);
        }
    });

    test("guardrails are reachable by ID in the user's admin orgs only", async () => {
        const now = Date.now();
        const [own, other] = await db
            .insert(aiGuardrails)
            .values(
                [orgId, otherOrgId].map((id) => ({
                    orgId: id,
                    createdAt: now,
                    updatedAt: now
                }))
            )
            .returning();
        const client = await connect(await issueToken());
        try {
            const updated = await client.callTool({
                name: "update_ai_guardrail",
                arguments: { guardrailId: own.guardrailId, enabled: false }
            });
            assert.ok(!updated.isError, text(updated));
            const got = await client.callTool({
                name: "get_ai_guardrail",
                arguments: { guardrailId: own.guardrailId }
            });
            assert.ok(!got.isError, text(got));
            assert.match(text(got), /"enabled": false/);

            const refused = await client.callTool({
                name: "get_ai_guardrail",
                arguments: { guardrailId: other.guardrailId }
            });
            assert.equal(refused.isError, true);
            assert.match(text(refused), /403/);
            assert.match(text(refused), /not the license or plan/);
        } finally {
            await client.close();
        }
    });

    test("read-only authorizations offer and run only reads", async () => {
        const client = await connect(await issueToken(true));
        const names = (await client.listTools()).tools.map((t) => t.name);
        assert.ok(names.includes("list_sites"));
        assert.ok(!names.includes("create_role"));

        const genericWrite = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "PUT /org/{orgId}/role",
                pathParams: { orgId },
                body: { name: testId("role") }
            }
        });
        assert.equal(genericWrite.isError, true);
        await client.close();
    });

    test("the token doesn't work on the integration API directly", async () => {
        const token = await issueToken();
        const res = await fetch(`${baseUrl}/v1/org/${orgId}/sites`, {
            headers: { authorization: `Bearer ${token}` }
        });
        assert.equal(res.status, 401);
    });

    test("losing admin everywhere ends access", async () => {
        const token = await issueToken();
        await db
            .delete(userOrgRoles)
            .where(
                and(
                    eq(userOrgRoles.userId, userId),
                    eq(userOrgRoles.roleId, adminRoleId)
                )
            );
        try {
            const res = await fetch(`${baseUrl}/v1/mcp`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream"
                },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/list"
                })
            });
            assert.equal(res.status, 401);
        } finally {
            await db
                .insert(userOrgRoles)
                .values({ userId, orgId, roleId: adminRoleId });
        }
    });
});

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authenticated } from "#dynamic/routers/integration";
import {
    actions,
    apiKeyActions,
    apiKeyOrg,
    apiKeys,
    db,
    sites
} from "@server/db";
import { build } from "@server/build";
import { hashPassword } from "@server/auth/password";
import { errorHandlerMiddleware } from "@server/middlewares";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { createMcpRouter } from "./index";

/**
 * The MCP endpoint end to end: a real API key, real HTTP, the tools calling
 * the integration API routes against the dev database.
 */

let server: Server;
let baseUrl: string;
let orgId: string;
let otherOrgId: string;
let siteId: number;
let otherSiteId: number;
const apiKeyId = testId("mcpkey");
const apiKeySecret = "mcp-test-secret-0123456789";
const authorization = `Bearer ${apiKeyId}.${apiKeySecret}`;

async function connect(query = "", auth: string | null = authorization) {
    const client = new Client({ name: "mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
        new URL(`${baseUrl}/v1/mcp${query}`),
        { requestInit: { headers: auth ? { authorization: auth } : {} } }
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
    [{ siteId }] = await db
        .insert(sites)
        .values({ orgId, niceId: "mcp-site", name: "MCP site", type: "newt" })
        .returning({ siteId: sites.siteId });
    [{ siteId: otherSiteId }] = await db
        .insert(sites)
        .values({
            orgId: otherOrgId,
            niceId: "other-site",
            name: "Other site",
            type: "newt"
        })
        .returning({ siteId: sites.siteId });

    await db.insert(apiKeys).values({
        apiKeyId,
        name: "MCP test key",
        apiKeyHash: await hashPassword(apiKeySecret),
        lastChars: apiKeySecret.slice(-4),
        createdAt: new Date().toISOString(),
        isRoot: false
    });
    await db.insert(apiKeyOrg).values({ apiKeyId, orgId });
    const allActions = await db
        .select({ actionId: actions.actionId })
        .from(actions);
    if (allActions.length) {
        await db
            .insert(apiKeyActions)
            .values(
                allActions.map((a) => ({ apiKeyId, actionId: a.actionId }))
            );
    }

    const app = express();
    app.use(express.json());
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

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
    await db.delete(apiKeys).where(eq(apiKeys.apiKeyId, apiKeyId));
    await deleteTestOrg(orgId);
    await deleteTestOrg(otherOrgId);
});

describe("MCP endpoint", { timeout: 60_000 }, () => {
    test("refuses requests without a valid API key", async () => {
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

        await assert.rejects(connect("", "Bearer nope.nope"));
    });

    test("lists product tools with annotations and instructions", async () => {
        const client = await connect();
        const { tools } = await client.listTools();
        const names = tools.map((t) => t.name);
        assert.ok(names.includes("create_site"));
        assert.ok(names.includes("create_google_idp"));
        assert.ok(names.includes("call_api_operation"));
        const del = tools.find((t) => t.name === "delete_site")!;
        assert.equal(del.annotations?.destructiveHint, true);
        assert.match(client.getInstructions() ?? "", /Pangolin/);
        await client.close();
    });

    test("get_context reports the key's organizations", async () => {
        const client = await connect();
        const result = await client.callTool({
            name: "get_context",
            arguments: {}
        });
        const ctx = JSON.parse(text(result));
        assert.deepEqual(ctx.apiKey.orgIds, [orgId]);
        assert.equal(ctx.readOnly, false);
        await client.close();
    });

    test("tools write through the integration API", async () => {
        const client = await connect();
        const roleName = testId("role");
        const created = await client.callTool({
            name: "create_role",
            arguments: { orgId, name: roleName, description: "from MCP" }
        });
        assert.equal(created.isError, undefined, text(created));

        const listed = await client.callTool({
            name: "list_roles",
            arguments: { orgId, query: roleName }
        });
        assert.match(text(listed), new RegExp(roleName));
        await client.close();
    });

    test("the key can't reach another organization", async () => {
        const client = await connect();
        const result = await client.callTool({
            name: "list_sites",
            arguments: { orgId: otherOrgId }
        });
        assert.equal(result.isError, true);
        assert.match(text(result), /403/);
        await client.close();
    });

    test("invalid input is refused before calling the API", async () => {
        const client = await connect();
        const result = await client.callTool({
            name: "create_role",
            arguments: { orgId }
        });
        assert.equal(result.isError, true);
        assert.match(text(result), /Invalid input/);
        await client.close();
    });

    test("read-only connections offer and run only reads", async () => {
        const client = await connect("?readonly=true");
        const names = (await client.listTools()).tools.map((t) => t.name);
        assert.ok(names.includes("list_sites"));
        assert.ok(!names.includes("create_site"));
        assert.ok(!names.includes("delete_site"));
        // the generic tool stays, limited to GET
        assert.ok(names.includes("call_api_operation"));

        const write = await client.callTool({
            name: "create_role",
            arguments: { orgId, name: testId("role") }
        });
        assert.equal(write.isError, true);
        assert.match(text(write), /read-only/);

        const genericWrite = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "PUT /org/{orgId}/role",
                pathParams: { orgId },
                body: { name: testId("role") }
            }
        });
        assert.equal(genericWrite.isError, true);
        assert.match(text(genericWrite), /read-only/);

        const genericRead = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "GET /org/{orgId}/roles",
                pathParams: { orgId }
            }
        });
        assert.equal(genericRead.isError, undefined, text(genericRead));
        await client.close();
    });

    test("generic API tools can be left out per connection", async () => {
        const client = await connect("?generic=false");
        const names = (await client.listTools()).tools.map((t) => t.name);
        assert.ok(!names.includes("call_api_operation"));
        assert.ok(!names.includes("search_api_operations"));
        assert.ok(names.includes("list_sites"));
        await client.close();
    });

    test("call_api_operation checks input against the route schema", async () => {
        const client = await connect();
        const result = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "PUT /org/{orgId}/role",
                pathParams: { orgId },
                body: { description: "no name" }
            }
        });
        assert.equal(result.isError, true);
        assert.match(text(result), /doesn't match/);
        await client.close();
    });

    test("prompts render workflows", async () => {
        const client = await connect();
        const { prompts } = await client.listPrompts();
        assert.ok(prompts.some((p) => p.name === "publish_web_app"));
        const prompt = await client.getPrompt({
            name: "publish_web_app",
            arguments: { app: "Grafana on 10.0.0.5:3000" }
        });
        assert.match((prompt.messages[0].content as any).text, /Grafana/);
        await client.close();
    });

    test("lists a site's resources by site ID", async () => {
        const client = await connect();
        const own = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "GET /site/{siteId}/public-resources",
                pathParams: { siteId }
            }
        });
        assert.equal(own.isError, undefined, text(own));
        assert.deepEqual(JSON.parse(text(own)).resources, []);

        const other = await client.callTool({
            name: "call_api_operation",
            arguments: {
                operation: "GET /site/{siteId}/resources",
                pathParams: { siteId: otherSiteId }
            }
        });
        assert.equal(other.isError, true);
        assert.match(text(other), /403/);
        await client.close();
    });

    test("paid tools on the Community Edition say they need an upgrade", async (t) => {
        if (build !== "oss") return t.skip("Community Edition only");
        const client = await connect();
        const { tools } = await client.listTools();
        const names = tools.map((tool) => tool.name);
        assert.equal(names.includes("set_login_page_branding"), false);

        const ctx = JSON.parse(
            text(await client.callTool({ name: "get_context", arguments: {} }))
        );
        assert.ok(
            ctx.unavailableOnThisEdition.tools.includes(
                "set_login_page_branding"
            )
        );
        for (const name of ctx.unavailableOnThisEdition.tools) {
            assert.equal(names.includes(name), false, name);
        }

        // a client with a stale tool list still gets a clear answer
        const result = await client.callTool({
            name: "set_login_page_branding",
            arguments: { orgId, resourceTitle: "Hi" }
        });
        assert.equal(result.isError, true);
        assert.match(text(result), /paid feature.*Community Edition/);

        const unknown = await client.callTool({
            name: "no_such_tool",
            arguments: {}
        });
        assert.match(text(unknown), /Unknown tool/);
        await client.close();
    });

    test("routes that can't work with an API key aren't served", async () => {
        for (const [method, path] of [
            ["GET", `/org/${orgId}/user-resources`],
            ["PUT", `/org/${orgId}/site/${siteId}/resource`],
            ["PUT", `/org/${orgId}/site/${siteId}/public-resource`]
        ]) {
            const res = await fetch(`${baseUrl}/v1${path}`, {
                method,
                headers: { authorization, "content-type": "application/json" },
                body: method === "PUT" ? "{}" : undefined
            });
            assert.equal(res.status, 404, `${method} ${path}`);
        }
    });
});

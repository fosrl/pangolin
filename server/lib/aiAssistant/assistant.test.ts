import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { authenticated } from "#dynamic/routers/integration";
import { db, roles, sites, userOrgRoles, userOrgs, users } from "@server/db";
import { errorHandlerMiddleware } from "@server/middlewares";
import { createMcpRouter } from "@server/mcp";
import { issueAssistantToken } from "@server/mcp/oauth/assistantTokens";
import { mcpLoopbackHeaders } from "@server/mcp/oauth/tokens";
import {
    createTestAdminRole,
    createTestOrg,
    deleteTestOrg,
    testId
} from "@test/db";
import { connectMcp } from "./mcpClient";
import { isPangolinTool, toolChanges } from "./pangolinTools";
import { getAiAssistantSystemPrompt } from "./prompt";
import { needsApproval } from "./approvals";
import { pruneOldToolResults } from "./history";
import type { ModelMessage } from "ai";

/**
 * The dashboard assistant's dashboard tools: this server's MCP endpoint,
 * reached with a per-request token as the signed-in admin, through the same
 * MCP client the assistant uses.
 */

let server: Server;
let mcpUrl: string;
let orgId: string;
const adminId = testId("assistant-admin");
const memberId = testId("assistant-member");

/** runs a tool from an MCP connection, as the model would */
function run(tool: unknown, input: Record<string, unknown>) {
    return (
        tool as { execute: (i: unknown, o: unknown) => Promise<any> }
    ).execute(input, { toolCallId: "test", messages: [] });
}

function text(result: any): string {
    return result.content.map((c: any) => c.text).join("\n");
}

before(async () => {
    orgId = await createTestOrg();
    const now = new Date().toISOString();
    await db.insert(users).values([
        {
            userId: adminId,
            username: adminId,
            type: "internal",
            dateCreated: now
        },
        {
            userId: memberId,
            username: memberId,
            type: "internal",
            dateCreated: now
        }
    ]);
    await db.insert(userOrgs).values([
        { userId: adminId, orgId },
        { userId: memberId, orgId }
    ]);
    const admin = { roleId: await createTestAdminRole(orgId) };
    const [member] = await db
        .insert(roles)
        .values({ orgId, name: "Member", isAdmin: false })
        .returning({ roleId: roles.roleId });
    await db.insert(userOrgRoles).values([
        { userId: adminId, orgId, roleId: admin.roleId },
        { userId: memberId, orgId, roleId: member.roleId }
    ]);

    const app = express();
    app.use(express.json());
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    mcpUrl = `${baseUrl}/v1/mcp`;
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
    await db.delete(users).where(eq(users.userId, adminId));
    await db.delete(users).where(eq(users.userId, memberId));
    if (orgId) await deleteTestOrg(orgId);
});

describe("dashboard assistant tools", { timeout: 60_000 }, () => {
    test("act as the signed-in admin, in their orgs", async () => {
        const { token, revoke } = issueAssistantToken(adminId);
        const conn = await connectMcp(mcpUrl, {
            headers: {
                authorization: `Bearer ${token}`,
                ...mcpLoopbackHeaders()
            }
        });
        try {
            assert.ok(conn.tools.get_context, "Pangolin tools offered");
            const ctx = JSON.parse(text(await run(conn.tools.get_context, {})));
            assert.deepEqual(ctx.signedInUser.orgIds, [orgId]);

            const name = testId("assistant-role");
            const created = await run(conn.tools.create_role, { orgId, name });
            assert.notEqual((created as any).isError, true, text(created));
            const [role] = await db
                .select()
                .from(roles)
                .where(eq(roles.name, name));
            assert.equal(role?.orgId, orgId);
        } finally {
            revoke();
            await conn.close();
        }
    });

    test("a read-only assistant (ai_assistant.read_only) can only look", async () => {
        const { token, revoke } = issueAssistantToken(adminId, {
            readOnly: true
        });
        const conn = await connectMcp(mcpUrl, {
            headers: {
                authorization: `Bearer ${token}`,
                ...mcpLoopbackHeaders()
            }
        });
        try {
            const ctx = JSON.parse(text(await run(conn.tools.get_context, {})));
            assert.deepEqual(ctx.signedInUser.orgIds, [orgId]);
            assert.ok(conn.tools.list_sites, "read tools offered");
            for (const name of ["create_role", "delete_site"]) {
                assert.equal(conn.tools[name], undefined, name);
            }
        } finally {
            revoke();
            await conn.close();
        }
    });

    test("delete a site together with its resources", async () => {
        // deleteResources checks two more actions, which a token (unlike a
        // signed-in session) has to pass through its key's permissions
        const [site] = await db
            .insert(sites)
            .values({
                orgId,
                niceId: testId("site"),
                name: "Assistant site",
                type: "local"
            })
            .returning({ siteId: sites.siteId });
        const { token, revoke } = issueAssistantToken(adminId);
        const conn = await connectMcp(mcpUrl, {
            headers: {
                authorization: `Bearer ${token}`,
                ...mcpLoopbackHeaders()
            }
        });
        try {
            const result = await run(conn.tools.delete_site, {
                siteId: site.siteId,
                deleteResources: "true"
            });
            assert.notEqual(result.isError, true, text(result));
            const left = await db
                .select()
                .from(sites)
                .where(eq(sites.siteId, site.siteId));
            assert.equal(left.length, 0);
        } finally {
            revoke();
            await conn.close();
        }
    });

    test("is refused without the loopback header, after revoking, and for non-admins", async () => {
        const { token, revoke } = issueAssistantToken(adminId);
        const noLoopback = await connectMcp(mcpUrl, {
            headers: { authorization: `Bearer ${token}` }
        });
        assert.deepEqual(Object.keys(noLoopback.tools), []);

        revoke();
        const revoked = await connectMcp(mcpUrl, {
            headers: {
                authorization: `Bearer ${token}`,
                ...mcpLoopbackHeaders()
            }
        });
        assert.deepEqual(Object.keys(revoked.tools), []);

        const member = issueAssistantToken(memberId);
        const notAdmin = await connectMcp(mcpUrl, {
            headers: {
                authorization: `Bearer ${member.token}`,
                ...mcpLoopbackHeaders()
            }
        });
        member.revoke();
        assert.deepEqual(Object.keys(notAdmin.tools), []);
    });
});

describe("approvals and prompt", () => {
    test("only Pangolin tools that change something need approval", () => {
        assert.equal(toolChanges("create_http_resource"), true);
        assert.equal(toolChanges("call_api_operation"), true);
        assert.equal(toolChanges("list_sites"), false);
        assert.equal(toolChanges("search_docs"), false);
        assert.equal(isPangolinTool("list_sites"), true);
        assert.equal(isPangolinTool("search_docs"), false);
    });

    test("tool results from the last questions stay, however many calls they took", () => {
        const call = (id: string): ModelMessage[] => [
            {
                role: "assistant",
                content: [
                    {
                        type: "tool-call",
                        toolCallId: id,
                        toolName: "list_sites",
                        input: {}
                    }
                ]
            },
            {
                role: "tool",
                content: [
                    {
                        type: "tool-result",
                        toolCallId: id,
                        toolName: "list_sites",
                        output: { type: "text", value: id }
                    }
                ]
            }
        ];
        const turn = (q: string, ids: string[]): ModelMessage[] => [
            { role: "user", content: q },
            ...ids.flatMap(call),
            { role: "assistant", content: `answer ${q}` }
        ];
        const messages = [
            ...turn("q1", ["a"]),
            ...turn("q2", ["b", "c", "d", "e"]),
            ...turn("q3", ["f"]),
            ...turn("q4", ["g"])
        ];
        const kept = JSON.stringify(pruneOldToolResults(messages, 3));
        // q1's lookup is gone; every lookup of q2 (four calls) stays
        assert.doesNotMatch(kept, /"toolCallId":"a"/);
        for (const id of ["b", "c", "d", "e", "f", "g"]) {
            assert.match(kept, new RegExp(`"toolCallId":"${id}"`));
        }
        // the answers all stay
        for (const q of ["q1", "q2", "q3", "q4"]) {
            assert.match(kept, new RegExp(`answer ${q}`));
        }
    });

    test("a user can allow all changes only where the server lets them", () => {
        assert.equal(needsApproval("always", false), true);
        assert.equal(needsApproval("always", true), true);
        assert.equal(needsApproval("user_choice", false), true);
        assert.equal(needsApproval("user_choice", true), false);
        assert.equal(needsApproval("never", false), false);
    });

    test("the prompt says what the assistant can do", () => {
        const acting = getAiAssistantSystemPrompt({
            cloud: false,
            docs: { available: true },
            pangolin: { available: true },
            requireApproval: true
        });
        assert.match(acting, /self-hosted/);
        assert.match(acting, /act as the user/);
        assert.match(acting, /Approve and Deny/);
        assert.doesNotMatch(acting, /This dashboard is https/);
        // the approval is the confirmation: no "are you sure?" first
        assert.match(acting, /don't ask "are you sure\?"/);
        assert.doesNotMatch(acting, /go-ahead in the chat first/);

        const noApproval = getAiAssistantSystemPrompt({
            cloud: false,
            docs: { available: true },
            pangolin: { available: true },
            requireApproval: false,
            dashboardUrl: "https://pangolin.example.com"
        });
        // dashboard links are paths, on the configured dashboard
        assert.match(
            noApproval,
            /This dashboard is https:\/\/pangolin\.example\.com/
        );
        assert.match(noApproval, /never a full URL/);
        assert.match(noApproval, /go-ahead in the chat first/);

        const readOnly = getAiAssistantSystemPrompt({
            cloud: false,
            docs: { available: true },
            pangolin: { available: true },
            requireApproval: false,
            readOnly: true
        });
        assert.match(readOnly, /made the assistant read-only/);
        assert.doesNotMatch(readOnly, /Approve and Deny/);
        assert.doesNotMatch(readOnly, /change the user's Pangolin setup/);

        const docsOnly = getAiAssistantSystemPrompt({
            cloud: true,
            docs: { available: true },
            pangolin: { available: false },
            requireApproval: false
        });
        assert.match(docsOnly, /Pangolin Cloud/);
        assert.match(docsOnly, /cannot see or change/);
        assert.doesNotMatch(docsOnly, /Approve and Deny/);
    });
});

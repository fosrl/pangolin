import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authenticated } from "#dynamic/routers/integration";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import {
    actions,
    aiGuardrails,
    apiKeyActions,
    apiKeyOrg,
    apiKeys,
    db,
    orgs,
    roles
} from "@server/db";
import { hashPassword } from "@server/auth/password";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { errorHandlerMiddleware } from "@server/middlewares";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { createMcpRouter } from "./index";

/**
 * Paid fields through MCP to the real routes: marked in the tool schemas,
 * and on an org without the feature, refused with the plan instead of being
 * ignored or failing with a 500. The refusals only run where device
 * approvals, two-factor enforcement and AI governance aren't licensed (the Community
 * Edition, or an enterprise build without a license).
 */

let server: Server;
let baseUrl: string;
let orgId: string;
let roleId: number;
let unlicensed = false;
let client: Client;
const apiKeyId = testId("paidkey");
const apiKeySecret = "paid-fields-test-secret-0123456789";

function text(result: any): string {
    return result.content.map((c: any) => c.text).join("\n");
}

async function storedRole() {
    const [role] = await db
        .select()
        .from(roles)
        .where(eq(roles.roleId, roleId));
    return role;
}

before(async () => {
    orgId = await createTestOrg();
    unlicensed =
        !(await isLicensedOrSubscribed(orgId, tierMatrix.deviceApprovals)) &&
        !(await isLicensedOrSubscribed(
            orgId,
            tierMatrix.twoFactorEnforcement
        )) &&
        !(await isLicensedOrSubscribed(orgId, tierMatrix.aiGovernance));
    [{ roleId }] = await db
        .insert(roles)
        .values({ orgId, name: "Paid fields", description: "before" })
        .returning({ roleId: roles.roleId });

    await db.insert(apiKeys).values({
        apiKeyId,
        name: "Paid fields test key",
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

    client = new Client({ name: "paid-fields-test", version: "1.0.0" });
    await client.connect(
        new StreamableHTTPClientTransport(new URL(`${baseUrl}/v1/mcp`), {
            requestInit: {
                headers: {
                    authorization: `Bearer ${apiKeyId}.${apiKeySecret}`
                }
            }
        })
    );
});

after(async () => {
    await client?.close();
    await new Promise((resolve) => server?.close(resolve));
    await db.delete(apiKeys).where(eq(apiKeys.apiKeyId, apiKeyId));
    if (orgId) await deleteTestOrg(orgId);
});

describe("paid fields", { timeout: 60_000 }, () => {
    test("tool inputs mark paid fields", async () => {
        const { tools } = await client.listTools();
        const updateRole = tools.find((t) => t.name === "update_role")!;
        const props = updateRole.inputSchema.properties as Record<string, any>;
        assert.match(
            props.requireDeviceApproval.description,
            /Paid feature \(Device approvals\)/
        );
        assert.doesNotMatch(props.name.description ?? "", /Paid feature/);
    });

    test("a paid field is refused with the plan, and nothing changes", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        const result = await client.callTool({
            name: "update_role",
            arguments: {
                roleId,
                requireDeviceApproval: true,
                description: "after"
            }
        });
        assert.equal(result.isError, true);
        assert.match(text(result), /403/);
        assert.match(
            text(result),
            /requireDeviceApproval \(Device approvals\)/
        );
        assert.match(text(result), /Nothing was changed/);

        const role = await storedRole();
        assert.equal(role.requireDeviceApproval, false);
        assert.equal(role.description, "before");
    });

    test("a paid field left off doesn't block the rest", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        const result = await client.callTool({
            name: "update_role",
            arguments: {
                roleId,
                requireDeviceApproval: false,
                description: "after"
            }
        });
        assert.equal(result.isError, undefined, text(result));
        assert.equal((await storedRole()).description, "after");
    });

    test("an update that changes nothing succeeds", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        // requireDeviceApproval is dropped as unchanged, leaving nothing
        const result = await client.callTool({
            name: "update_role",
            arguments: { roleId, requireDeviceApproval: false }
        });
        assert.equal(result.isError, undefined, text(result));
    });

    test("org settings follow the same rules", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        const refused = await client.callTool({
            name: "update_org_settings",
            arguments: { orgId, requireTwoFactor: true, name: "Renamed" }
        });
        assert.equal(refused.isError, true);
        assert.match(
            text(refused),
            /requireTwoFactor \(Two-factor enforcement\)/
        );

        const ok = await client.callTool({
            name: "update_org_settings",
            arguments: { orgId, requireTwoFactor: false, name: "Renamed" }
        });
        assert.equal(ok.isError, undefined, text(ok));
        const [org] = await db.select().from(orgs).where(eq(orgs.orgId, orgId));
        assert.equal(org.name, "Renamed");
        assert.notEqual(org.requireTwoFactor, true);
    });

    test("a role can block AI apps for free, but not guard them", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        const call = (args: Record<string, unknown>) =>
            client.callTool({
                name: "update_role_ai_governance",
                arguments: { roleId, ...args }
            });

        const blocked = await call({
            enabled: true,
            requireApproval: false,
            apps: { "chatgpt-web": "block" },
            gatewaySiteResourceId: null
        });
        assert.equal(blocked.isError, undefined, text(blocked));

        for (const args of [
            { apps: { "claude-code": "guard" } },
            { requireApproval: true },
            { gatewaySiteResourceId: 1 }
        ]) {
            const refused = await call(args);
            assert.equal(refused.isError, true);
            assert.match(text(refused), /403/);
            assert.match(text(refused), /paid feature/);
        }

        const after = await client.callTool({
            name: "get_role_ai_governance",
            arguments: { roleId }
        });
        assert.match(text(after), /"chatgpt-web":\s*"block"/);
        assert.doesNotMatch(text(after), /claude-code/);
    });

    test("guardrails can be turned off, not on or changed", async (t) => {
        if (!unlicensed) return t.skip("licensed here");
        const refused = await client.callTool({
            name: "create_ai_guardrail",
            arguments: { orgId, roleId, secretsEnabled: true }
        });
        assert.equal(refused.isError, true);
        assert.match(text(refused), /secretsEnabled \(AI secrets detection\)/);

        // saved while the org was licensed
        const now = Date.now();
        const piiDetectors = [{ type: "EMAIL", action: "block" }];
        const [{ guardrailId }] = await db
            .insert(aiGuardrails)
            .values({
                orgId,
                roleId,
                secretsEnabled: true,
                secretsAction: "redact",
                piiDetectors: JSON.stringify(piiDetectors),
                regexRules: "[]",
                enabled: true,
                createdAt: now,
                updatedAt: now
            })
            .returning({ guardrailId: aiGuardrails.guardrailId });
        const update = (args: Record<string, unknown>) =>
            client.callTool({
                name: "update_ai_guardrail",
                arguments: { guardrailId, ...args }
            });

        const changed = await update({
            piiDetectors: [{ type: "EMAIL", action: "detect" }]
        });
        assert.equal(changed.isError, true);
        assert.match(text(changed), /piiDetectors \(AI governance\)/);

        // unchanged values don't get in the way of turning it off
        const off = await update({
            secretsAction: "redact",
            piiDetectors,
            enabled: false
        });
        assert.equal(off.isError, undefined, text(off));
        const [row] = await db
            .select()
            .from(aiGuardrails)
            .where(eq(aiGuardrails.guardrailId, guardrailId));
        assert.equal(row.enabled, false);
        assert.equal(row.piiDetectors, JSON.stringify(piiDetectors));

        const on = await update({ enabled: true });
        assert.equal(on.isError, true);
    });
});

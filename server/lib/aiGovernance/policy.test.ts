import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { AI_APP_CATALOG } from "@app/lib/aiAppCatalog";
import { resolveAiCapabilityFromPath } from "@server/lib/aiCapabilities";
import { assemblePolicyApps, collectLists, type PolicyList } from "./policy";

function list(
    aiAppListId: number,
    mode: "block" | "regulate",
    apps: string[]
): PolicyList {
    return {
        aiAppListId,
        mode,
        apps: JSON.stringify(apps),
        routing: "device",
        gatewaySiteResourceId: null
    };
}

describe("AI policy without regulation", () => {
    test("block lists apply when nothing is regulated", () => {
        const collected = collectLists([
            {
                roleId: 1,
                requireApproval: false,
                list: list(1, "block", ["chatgpt-web"])
            },
            {
                roleId: 1,
                requireApproval: false,
                list: list(2, "regulate", ["claude-code"])
            }
        ]);
        const apps = assemblePolicyApps(collected.blocked, new Map());
        assert.equal(apps.find((a) => a.id === "chatgpt-web")?.action, "block");
        // chatgpt-desktop and codex share chatgpt.com, so they pass through.
        assert.equal(
            apps.find((a) => a.id === "chatgpt-desktop")?.action,
            "allow"
        );
        // The regulate list is ignored without regulation.
        assert.equal(
            apps.find((a) => a.id === "claude-code"),
            undefined
        );
    });

    test("only regulate lists gives an empty policy", () => {
        const collected = collectLists([
            {
                roleId: 1,
                requireApproval: true,
                list: list(1, "regulate", ["claude-code"])
            }
        ]);
        assert.deepEqual(assemblePolicyApps(collected.blocked, new Map()), []);
    });

    test("block-only apps are blocked on every host they own", () => {
        const collected = collectLists([
            {
                roleId: 1,
                requireApproval: false,
                list: list(1, "block", ["perplexity"])
            }
        ]);
        const apps = assemblePolicyApps(collected.blocked, new Map());
        assert.equal(apps.length, 1);
        assert.equal(apps[0].action, "block");
        assert.deepEqual(apps[0].matchers, [
            { hosts: ["perplexity.ai", "*.perplexity.ai"] }
        ]);
    });

    test("a blocked host stays blocked for apps that also use it", () => {
        const hosts = (id: string, blocked: string[]) =>
            assemblePolicyApps(
                new Set(blocked),
                new Map([["opencode", { action: "regulate" as const }]])
            )
                .find((a) => a.id === id)
                ?.matchers.flatMap((m) => m.hosts) ?? [];
        assert.ok(hosts("opencode", []).includes("api.deepseek.com"));

        const withBlock = hosts("opencode", ["deepseek"]);
        assert.ok(!withBlock.includes("api.deepseek.com"));
        assert.ok(withBlock.includes("api.groq.com"));
        assert.ok(hosts("deepseek", ["deepseek"]).includes("*.deepseek.com"));
        // Blocking OpenCode itself covers all of its hosts
        assert.ok(
            hosts("opencode", ["opencode", "deepseek"]).includes(
                "api.deepseek.com"
            )
        );
    });

    test("the gateway serves every path an app is routed to", () => {
        for (const app of AI_APP_CATALOG) {
            const hosts = app.matchers.flatMap((m) => m.hosts);
            for (const route of app.upstreamRoutes ?? []) {
                const label = `${app.id} ${route.host}${route.path}`;
                const path = (p: string) => p.replace("*", "some-model");
                assert.ok(hosts.includes(route.host), label);
                assert.ok(
                    resolveAiCapabilityFromPath(path(route.gatewayPath)),
                    label
                );
                assert.ok(
                    app.inspectPaths.some((p) =>
                        new RegExp(p, "i").test(path(route.path))
                    ),
                    `${label} is not inspected`
                );
            }
        }
    });

    test("catalog ids and hosts are unique where it matters", () => {
        const ids = AI_APP_CATALOG.map((a) => a.id);
        assert.equal(new Set(ids).size, ids.length);
        // A block-only app is recognised by host alone, so no other app may
        // share its hosts or it would take that app's traffic too.
        const hostOwners = new Map<string, string[]>();
        for (const app of AI_APP_CATALOG) {
            for (const host of new Set(app.matchers.flatMap((m) => m.hosts))) {
                hostOwners.set(host, [...(hostOwners.get(host) ?? []), app.id]);
            }
        }
        for (const app of AI_APP_CATALOG) {
            if (app.inspectPaths.length > 0) continue;
            for (const host of app.matchers.flatMap((m) => m.hosts)) {
                assert.deepEqual(hostOwners.get(host), [app.id], host);
            }
        }
    });
});

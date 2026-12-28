/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    AI_PII_DEFINITIONS,
    getAiApp,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import {
    assemblePolicyApps,
    collectLists,
    type PolicyGuardrail,
    type PolicyList,
    type RoleListRow
} from "@server/lib/aiGovernance/policy";
import { buildRegulatedApps, type ApprovalDecision } from "./regulate";

let nextId = 1;

function list(
    overrides: Partial<Omit<PolicyList, "apps">> & { apps: string[] }
): PolicyList {
    const { apps, ...rest } = overrides;
    return {
        aiAppListId: nextId++,
        mode: "regulate",
        routing: "device",
        gatewaySiteResourceId: null,
        ...rest,
        apps: JSON.stringify(apps)
    };
}

/** A role's guardrails, as stored in aiGuardrails. */
function guard(
    overrides: Partial<Omit<PolicyGuardrail, "piiDetectors" | "regexRules">> & {
        piiDetectors?: unknown[];
        regexRules?: unknown[];
    } = {}
): PolicyGuardrail {
    const { piiDetectors = [], regexRules = [], ...rest } = overrides;
    return {
        secretsEnabled: false,
        secretsAction: "block",
        ...rest,
        piiDetectors: JSON.stringify(piiDetectors),
        regexRules: JSON.stringify(regexRules)
    };
}

function row(l: PolicyList, requireApproval = false, roleId = 1): RoleListRow {
    return { roleId, requireApproval, list: l };
}

function rule(overrides: Partial<AiRegexRule>): AiRegexRule {
    return {
        name: "rule",
        pattern: "secret",
        flags: "",
        action: "detect",
        redactionStrategy: "replace",
        entityType: "",
        allowedValues: [],
        ...overrides
    };
}

function build(
    rows: RoleListRow[],
    opts: {
        guardrails?: PolicyGuardrail[];
        gateways?: Map<number, string>;
        decisions?: Map<string, ApprovalDecision>;
        hasUser?: boolean;
        secretsDetection?: boolean;
    } = {}
) {
    const collected = collectLists(rows);
    return assemblePolicyApps(
        collected.blocked,
        buildRegulatedApps(
            collected,
            opts.guardrails ?? [],
            opts.gateways ?? new Map(),
            opts.decisions ?? new Map(),
            opts.hasUser ?? true,
            { secretsDetection: opts.secretsDetection ?? true }
        )
    );
}

function app(apps: ReturnType<typeof build>, id: string) {
    return apps.find((a) => a.id === id);
}

describe("AI policy", () => {
    test("no lists gives an empty policy", () => {
        assert.deepEqual(build([]), []);
    });

    test("a block list beats a regulate list for the same app", () => {
        const apps = build([
            row(list({ apps: ["claude-code"] })),
            row(list({ mode: "block", apps: ["claude-code"] }), false, 2)
        ]);
        const claude = app(apps, "claude-code");
        assert.equal(claude?.action, "block");
        assert.equal(claude?.guardrails, undefined);
    });

    test("apps sharing a host with a governed app are sent as allow", () => {
        // claude-web shares claude.ai with claude-desktop.
        const apps = build([
            row(list({ mode: "block", apps: ["claude-web"] }))
        ]);
        assert.equal(app(apps, "claude-web")?.action, "block");
        assert.equal(app(apps, "claude-desktop")?.action, "allow");
        // Grok Build (cursor) shares no host with claude-web, so it is left out.
        assert.equal(app(apps, "cursor"), undefined);
    });

    test("every regulated app gets the role guardrails", () => {
        const apps = build(
            [
                row(list({ apps: ["codex-cli"] })),
                row(list({ apps: ["opencode"] }), false, 2)
            ],
            {
                guardrails: [
                    guard({ regexRules: [rule({ name: "a", pattern: "x" })] })
                ]
            }
        );
        for (const id of ["codex-cli", "opencode"]) {
            assert.equal(app(apps, id)?.action, "regulate");
            assert.deepEqual(
                app(apps, id)?.guardrails?.regex.map((r) => r.pattern),
                ["x"]
            );
        }
    });

    test("a regulated app with no role guardrails gets none", () => {
        const apps = build([row(list({ apps: ["codex-cli"] }))]);
        assert.deepEqual(app(apps, "codex-cli")?.guardrails, {
            secrets: null,
            regex: []
        });
    });

    test("guardrails of several roles are combined", () => {
        const apps = build([row(list({ apps: ["codex-cli"] }))], {
            guardrails: [
                guard({
                    regexRules: [
                        rule({ name: "a", pattern: "x", action: "detect" }),
                        rule({ name: "b", pattern: "y" })
                    ]
                }),
                guard({
                    secretsEnabled: true,
                    secretsAction: "redact",
                    regexRules: [
                        rule({ name: "a2", pattern: "x", action: "block" })
                    ]
                })
            ]
        });
        const codex = app(apps, "codex-cli");
        assert.equal(codex?.action, "regulate");
        assert.deepEqual(codex?.guardrails?.secrets, { action: "redact" });
        const rules = codex?.guardrails?.regex ?? [];
        assert.equal(rules.length, 2);
        assert.equal(rules.find((r) => r.pattern === "x")?.action, "block");
    });

    test("secrets action takes the strictest across roles", () => {
        const apps = build([row(list({ apps: ["opencode"] }))], {
            guardrails: [
                guard({ secretsEnabled: true, secretsAction: "detect" }),
                guard({ secretsEnabled: true, secretsAction: "block" }),
                // Turned off, so its action doesn't count.
                guard({ secretsEnabled: false, secretsAction: "redact" })
            ]
        });
        assert.deepEqual(app(apps, "opencode")?.guardrails?.secrets, {
            action: "block"
        });
    });

    test("a merged rule only keeps values every role allows", () => {
        const apps = build([row(list({ apps: ["claude-code"] }))], {
            guardrails: [
                guard({
                    regexRules: [
                        rule({ allowedValues: ["a@x.com", "b@x.com"] })
                    ]
                }),
                guard({ regexRules: [rule({ allowedValues: ["B@X.com"] })] })
            ]
        });
        const rules = app(apps, "claude-code")?.guardrails?.regex ?? [];
        assert.deepEqual(rules[0].allowedValues, ["b@x.com"]);
    });

    test("PII detectors are sent as rules, merged across roles", () => {
        const apps = build([row(list({ apps: ["claude-code"] }))], {
            guardrails: [
                guard({
                    piiDetectors: [
                        { type: "EMAIL", action: "redact" },
                        { type: "CREDIT_CARD", action: "detect" }
                    ]
                }),
                guard({
                    piiDetectors: [
                        { type: "EMAIL", action: "block" },
                        { type: "NOT_A_TYPE", action: "block" }
                    ],
                    // Same pattern as the email detector: merged into it.
                    regexRules: [
                        rule({
                            name: "mine",
                            pattern: AI_PII_DEFINITIONS.EMAIL.pattern,
                            flags: AI_PII_DEFINITIONS.EMAIL.flags,
                            action: "detect"
                        })
                    ]
                })
            ]
        });
        const rules = app(apps, "claude-code")?.guardrails?.regex ?? [];
        assert.deepEqual(
            rules.map((r) => [r.entityType, r.action, r.validate]),
            [
                ["EMAIL", "block", undefined],
                ["CREDIT_CARD", "detect", "card"]
            ]
        );
        assert.equal(rules[1].pattern, AI_PII_DEFINITIONS.CREDIT_CARD.pattern);
    });

    test("a PII detector can use its own pattern and allowed values", () => {
        const apps = build([row(list({ apps: ["claude-code"] }))], {
            guardrails: [
                guard({
                    piiDetectors: [
                        {
                            type: "CREDIT_CARD",
                            action: "block",
                            pattern: "\\b\\d{16}\\b",
                            allowedValues: ["4111111111111111"]
                        },
                        // Lookarounds aren't RE2, so this detector is dropped.
                        { type: "EMAIL", action: "block", pattern: "(?=x)" }
                    ]
                })
            ]
        });
        const rules = app(apps, "claude-code")?.guardrails?.regex ?? [];
        assert.equal(rules.length, 1);
        assert.equal(rules[0].pattern, "\\b\\d{16}\\b");
        assert.deepEqual(rules[0].allowedValues, ["4111111111111111"]);
        // Still a card detector, so olm still checks Luhn.
        assert.equal(rules[0].validate, "card");
    });

    test("Antigravity's CLI and desktop app are told apart", () => {
        const matches = (id: string, ua: string) =>
            (getAiApp(id)?.matchers ?? []).some(
                (m) =>
                    m.userAgent !== undefined &&
                    new RegExp(m.userAgent, "i").test(ua)
            );
        // Seen from agy 1.5.22.
        const cli =
            "antigravity/cli/1.5.22 (aidev_client; os_type=linux; arch=amd64)";
        assert.ok(matches("antigravity-cli", cli));
        assert.ok(!matches("antigravity-desktop", cli));
        // Not seen yet: the desktop app is assumed to send this shape.
        const desktop = "antigravity/1.11.5 linux/amd64";
        assert.ok(matches("antigravity-desktop", desktop));
        assert.ok(!matches("antigravity-cli", desktop));
    });

    test("gateway routing applies only when the client can reach it", () => {
        const gwList = list({
            apps: ["claude-code", "claude-desktop"],
            routing: "gateway",
            gatewaySiteResourceId: 42
        });
        const reachable = build([row(gwList)], {
            gateways: new Map([[42, "https://ai.internal"]])
        });
        assert.equal(
            app(reachable, "claude-code")?.upstream?.url,
            "https://ai.internal"
        );
        // Claude Desktop has no upstream routes, so it stays on the device.
        assert.equal(app(reachable, "claude-desktop")?.upstream, undefined);

        const unreachable = build([row(gwList)]);
        assert.equal(app(unreachable, "claude-code")?.action, "regulate");
        assert.equal(app(unreachable, "claude-code")?.upstream, undefined);
    });

    test("collectLists reports the gateways regulate lists route through", () => {
        const collected = collectLists([
            row(
                list({
                    apps: ["claude-code"],
                    routing: "gateway",
                    gatewaySiteResourceId: 7
                })
            ),
            row(list({ mode: "block", apps: ["cursor"] }))
        ]);
        assert.deepEqual(collected.gatewayIds, [7]);
    });

    test("approval states map to policy actions", () => {
        const rows = [row(list({ apps: ["codex-cli"] }), true)];
        const action = (decision?: ApprovalDecision) =>
            app(
                build(rows, {
                    decisions: decision
                        ? new Map([["codex-cli", decision]])
                        : new Map()
                }),
                "codex-cli"
            )?.action;
        assert.equal(action(), "request");
        assert.equal(action("pending"), "pending");
        assert.equal(action("denied"), "denied");
        assert.equal(action("approved"), "regulate");
    });

    test("approval-required apps are blocked on machine clients", () => {
        const apps = build([row(list({ apps: ["codex-cli"] }), true)], {
            hasUser: false
        });
        assert.equal(app(apps, "codex-cli")?.action, "block");
    });

    test("approval is only needed when a role requiring it regulates the app", () => {
        const apps = build([
            row(list({ apps: ["codex-cli"] }), false, 1),
            row(list({ apps: ["opencode"] }), true, 2)
        ]);
        assert.equal(app(apps, "codex-cli")?.action, "regulate");
        assert.equal(app(apps, "opencode")?.action, "request");
    });

    test("apps come out in catalog order", () => {
        const apps = build([
            row(list({ mode: "block", apps: ["chatgpt-web", "claude-code"] }))
        ]);
        const ids = apps.map((a) => a.id);
        assert.ok(ids.indexOf("claude-code") < ids.indexOf("chatgpt-web"));
    });

    test("guardrails only run on the model endpoints of a regulated app", () => {
        const apps = build([row(list({ apps: ["claude-web"] }))]);
        const web = app(apps, "claude-web");
        assert.deepEqual(
            web?.inspectPaths,
            getAiApp("claude-web")?.inspectPaths
        );

        const inspected = (id: string, path: string) =>
            (getAiApp(id)?.inspectPaths ?? []).some((p) =>
                new RegExp(p, "i").test(path)
            );
        const org = "1b2c3d4e-0000-4000-8000-000000000000";
        const chat = `/api/organizations/${org}/chat_conversations/${org}`;
        // Paths seen from claude.ai and chatgpt.com in Chrome (December 2026).
        const rpc =
            "/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService";
        assert.ok(inspected("claude-web", `${rpc}/PerformAction`));
        assert.ok(!inspected("claude-web", `${rpc}/StreamTimeline`));
        assert.ok(!inspected("claude-web", `${rpc}/ReportViewing`));
        assert.ok(!inspected("claude-web", "/api/event_logging/v2/batch"));
        assert.ok(inspected("claude-desktop", `${rpc}/PerformAction`));
        assert.ok(
            inspected("chatgpt-web", "/unauth-mweb/conversation/prepare")
        );
        // Signed out, the prompt is a form field of conversation/updates.
        assert.ok(
            inspected("chatgpt-web", "/unauth-mweb/conversation/updates")
        );
        assert.ok(inspected("chatgpt-web", "/backend-api/f/conversation"));
        assert.ok(
            !inspected(
                "chatgpt-web",
                "/unauth-mweb/sentinel/chat-requirements/prepare"
            )
        );
        assert.ok(!inspected("chatgpt-web", "/backend-anon/bazaar/visibility"));
        assert.ok(!inspected("chatgpt-web", "/unauth-mweb/events/business"));
        assert.ok(inspected("claude-web", `${chat}/completion`));
        assert.ok(inspected("claude-web", `${chat}/retry_completion`));
        assert.ok(!inspected("claude-web", "/api/auth/send_magic_link"));
        assert.ok(
            !inspected("claude-web", `/api/organizations/${org}/settings`)
        );
        for (const path of [
            "/v1/messages",
            "/anthropic/v1/messages",
            "/openai/v1/chat/completions",
            "/openai/v1/responses",
            "/model/us.anthropic.claude-opus-5-v1:0/converse-stream",
            "/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-opus-5:streamRawPredict",
            "/v3/ai/language-model"
        ]) {
            assert.ok(inspected("opencode", path), path);
        }
        assert.ok(!inspected("opencode", "/v1/models"));
        assert.ok(inspected("claude-code", "/v1/messages"));
        assert.ok(!inspected("claude-code", "/api/event_logging/batch"));
        assert.ok(inspected("codex-cli", "/backend-api/codex/responses"));
        assert.ok(inspected("codex-cli", "/v1/responses"));
        assert.ok(inspected("chatgpt-web", "/backend-api/f/conversation"));
        assert.ok(!inspected("chatgpt-web", "/backend-api/conversations"));
        assert.ok(
            inspected("antigravity-cli", "/v1internal:streamGenerateContent")
        );
        assert.ok(
            inspected(
                "cursor",
                "/aiserver.v1.ChatService/StreamUnifiedChatWithTools"
            )
        );
        assert.ok(
            !inspected("cursor", "/aiserver.v1.DashboardService/GetTeams")
        );
    });

    test("blocked apps carry no inspect paths", () => {
        const apps = build([
            row(list({ apps: ["claude-web"], mode: "block" }))
        ]);
        assert.equal(app(apps, "claude-web")?.inspectPaths, undefined);
    });

    test("Codex CLI is recognised by each originator it sends", () => {
        const codex = getAiApp("codex-cli");
        const matches = (ua: string, originator: string) =>
            (codex?.matchers ?? []).some(
                (m) =>
                    (m.userAgent === undefined ||
                        new RegExp(m.userAgent, "i").test(ua)) &&
                    Object.entries(m.headers ?? {}).every(([, p]) =>
                        new RegExp(p, "i").test(originator)
                    )
            );
        for (const o of ["codex-tui", "codex_cli_rs", "codex_exec"]) {
            assert.ok(matches(`${o}/0.173.0 (Arch Linux; x86_64)`, o), o);
            assert.ok(matches(`${o}/0.173.0`, ""), `${o} user agent`);
        }
        assert.ok(!matches("codex_vscode/0.173.0", "codex_vscode"));
        assert.ok(!matches("Mozilla/5.0", ""));
    });
});

describe("AI policy licensing", () => {
    test("secrets detection is left out without the secrets feature", () => {
        const apps = build([row(list({ apps: ["claude-code"] }))], {
            guardrails: [
                guard({ secretsEnabled: true, regexRules: [rule({})] })
            ],
            secretsDetection: false
        });
        const claude = app(apps, "claude-code");
        assert.equal(claude?.action, "regulate");
        assert.equal(claude?.guardrails?.secrets, null);
        assert.equal(claude?.guardrails?.regex.length, 1);
    });

    test("block-only apps on a regulate list are not regulated", () => {
        const apps = build([row(list({ apps: ["perplexity"] }))]);
        assert.deepEqual(apps, []);
    });
});

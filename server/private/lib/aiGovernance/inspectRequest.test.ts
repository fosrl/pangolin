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
    type AiGuardrailAction,
    type AiPiiType
} from "@app/lib/aiAppCatalog";
import type { AiCapability } from "@server/lib/aiCapabilities";
import type { AiPolicyRegexRule } from "@server/lib/aiGovernance/policy";
import {
    SECRET_GLOBAL_ALLOWLISTS,
    SECRET_RULES
} from "@server/lib/aiGovernance/secretRules.gen";
import { RE2JS } from "re2js";
import { compileGuardrails } from "./inspect";
import { inspectRequestBody } from "./inspectRequest";

function pii(
    type: AiPiiType,
    action: AiGuardrailAction = "redact",
    overrides: Partial<AiPolicyRegexRule> = {}
): AiPolicyRegexRule {
    const { name, pattern, flags, validate } = AI_PII_DEFINITIONS[type];
    return {
        name,
        pattern,
        flags,
        action,
        redactionStrategy: "replace",
        entityType: type,
        allowedValues: [],
        ...(validate ? { validate } : {}),
        ...overrides
    };
}

const EMAIL = compileGuardrails({ secrets: null, regex: [pii("EMAIL")] });
const PHONE = compileGuardrails({
    secrets: null,
    regex: [pii("PHONE_NUMBER")]
});
const SECRETS = compileGuardrails({
    secrets: { action: "block" },
    regex: []
});

/** Inspects one user message and returns its text afterwards. */
async function inspectMessage(guardrails: typeof EMAIL, content: string) {
    const body = { messages: [{ role: "user", content }] };
    const verdict = await inspectRequestBody(guardrails, "openai_chat", body);
    return { text: body.messages[0].content, verdict };
}

describe("where text is found", () => {
    const bodies: [AiCapability, unknown, unknown][] = [
        [
            "openai_chat",
            { messages: [{ role: "user", content: "mail bob@example.com" }] },
            { messages: [{ role: "user", content: "mail [EMAIL]" }] }
        ],
        [
            "openai_responses",
            { instructions: "ask a@b.io", input: "mail bob@example.com" },
            { instructions: "ask a@b.io", input: "mail [EMAIL]" }
        ],
        [
            "anthropic_messages",
            {
                system: "co-author noreply@anthropic.com",
                tools: [{ name: "Bash", description: "mail ops@example.com" }],
                messages: [
                    {
                        role: "user",
                        content: [
                            {
                                type: "tool_result",
                                tool_use_id: "toolu_1",
                                content: [
                                    { type: "text", text: "bob@example.com" }
                                ]
                            }
                        ]
                    }
                ]
            },
            {
                system: "co-author noreply@anthropic.com",
                tools: [{ name: "Bash", description: "mail ops@example.com" }],
                messages: [
                    {
                        role: "user",
                        content: [
                            {
                                type: "tool_result",
                                tool_use_id: "toolu_1",
                                content: [{ type: "text", text: "[EMAIL]" }]
                            }
                        ]
                    }
                ]
            }
        ],
        [
            "gemini_generate_content",
            {
                systemInstruction: { parts: [{ text: "a@b.io" }] },
                contents: [{ role: "user", parts: [{ text: "x@y.io" }] }]
            },
            {
                systemInstruction: { parts: [{ text: "a@b.io" }] },
                contents: [{ role: "user", parts: [{ text: "[EMAIL]" }] }]
            }
        ],
        [
            "bedrock_converse",
            {
                system: [{ text: "a@b.io" }],
                messages: [{ role: "user", content: [{ text: "x@y.io" }] }]
            },
            {
                system: [{ text: "a@b.io" }],
                messages: [{ role: "user", content: [{ text: "[EMAIL]" }] }]
            }
        ],
        [
            "bedrock_model_invoke",
            { inputText: "x@y.io" },
            { inputText: "[EMAIL]" }
        ]
    ];
    for (const [capability, body, expected] of bodies) {
        test(capability, async () => {
            const verdict = await inspectRequestBody(EMAIL, capability, body);
            assert.deepEqual(body, expected);
            assert.deepEqual(verdict.rules, ["Email address"]);
            assert.equal(verdict.blocked, false);
        });
    }

    test("a harness field name below the top level is checked", async () => {
        const body = { messages: [{ system: "c@d.io" }] };
        await inspectRequestBody(EMAIL, "anthropic_messages", body);
        assert.deepEqual(body, { messages: [{ system: "[EMAIL]" }] });
    });

    test("deeply nested bodies don't overflow the stack", async () => {
        const depth = 200_000;
        const body = JSON.parse(
            `{"m":${"[".repeat(depth)}"a@b.io"${"]".repeat(depth)}}`
        );
        const verdict = await inspectRequestBody(EMAIL, "openai_chat", body);
        assert.deepEqual(verdict.rules, ["Email address"]);
    });
});

describe("what is left alone", () => {
    test("ids that look like phone numbers", async () => {
        const body = {
            messages: [
                { role: "tool", tool_call_id: "call-5551234567", content: "ok" }
            ]
        };
        const before = structuredClone(body);
        const verdict = await inspectRequestBody(PHONE, "openai_chat", body);
        assert.deepEqual(body, before);
        assert.deepEqual(verdict.rules, []);
    });

    test("file data, but not text passed as file data", async () => {
        const body = {
            messages: [
                {
                    role: "user",
                    content: [
                        { source: { type: "base64", data: "ab/5551234567/a" } },
                        { url: "data:image/png;base64,ab/5551234567/a" },
                        { source: { type: "text", data: "5551234567" } },
                        { url: "data:text/plain;base64,call 555-123-4567" }
                    ]
                }
            ]
        };
        await inspectRequestBody(PHONE, "anthropic_messages", body);
        assert.deepEqual(body.messages[0].content, [
            { source: { type: "base64", data: "ab/5551234567/a" } },
            { url: "data:image/png;base64,ab/5551234567/a" },
            { source: { type: "text", data: "[PHONE_NUMBER]" } },
            { url: "data:text/plain;base64,call [PHONE_NUMBER]" }
        ]);
    });

    test("signed reasoning, but not a message with a signature added", async () => {
        const thinking = {
            type: "thinking",
            thinking: "bob@example.com",
            signature: "sig"
        };
        const reasoningText = { text: "bob@example.com", signature: "sig" };
        const body = {
            messages: [
                {
                    role: "assistant",
                    content: [thinking, { reasoningContent: { reasoningText } }]
                },
                { role: "user", signature: "sig", content: "bob@example.com" }
            ]
        };
        await inspectRequestBody(EMAIL, "anthropic_messages", body);
        assert.equal(thinking.thinking, "bob@example.com");
        assert.equal(reasoningText.text, "bob@example.com");
        assert.equal(body.messages[1].content, "[EMAIL]");
    });

    test("system reminders, but not the text around them", async () => {
        const { text } = await inspectMessage(
            EMAIL,
            "a@b.io <system-reminder>c@d.io</system-reminder> e@f.io"
        );
        assert.equal(
            text,
            "[EMAIL] <system-reminder>c@d.io</system-reminder> [EMAIL]"
        );
        const open = await inspectMessage(EMAIL, "<system-reminder>c@d.io");
        assert.equal(open.text, "<system-reminder>[EMAIL]");
    });
});

describe("tool arguments", () => {
    test("a tool's own id and type fields are checked", async () => {
        const body = {
            messages: [
                {
                    role: "assistant",
                    content: [
                        {
                            type: "tool_use",
                            id: "toolu_1",
                            input: { id: "bob@example.com", type: "a@b.io" }
                        }
                    ]
                }
            ]
        };
        await inspectRequestBody(EMAIL, "anthropic_messages", body);
        assert.deepEqual(body.messages[0].content[0].input, {
            id: "[EMAIL]",
            type: "[EMAIL]"
        });
    });

    test("arguments sent as a JSON string stay valid JSON", async () => {
        const call = {
            name: "send",
            // The escaped newline must not become part of the match.
            arguments: JSON.stringify({ id: "x\nbob@example.com", n: 1 })
        };
        const body = { messages: [{ tool_calls: [{ function: call }] }] };
        await inspectRequestBody(EMAIL, "openai_chat", body);
        assert.deepEqual(JSON.parse(call.arguments), {
            id: "x\n[EMAIL]",
            n: 1
        });
    });
});

describe("rules", () => {
    test("each action is reported and only redact changes the text", async () => {
        const guardrails = compileGuardrails({
            secrets: null,
            regex: [
                pii("EMAIL", "redact"),
                pii("US_SSN", "detect"),
                pii("IP_ADDRESS", "block")
            ]
        });
        const { text, verdict } = await inspectMessage(
            guardrails,
            "a@b.io 123-45-6789 10.0.0.1"
        );
        assert.equal(text, "[EMAIL] 123-45-6789 10.0.0.1");
        assert.deepEqual([...verdict.redacted], ["Email address"]);
        assert.deepEqual([...verdict.detected], ["US Social Security Number"]);
        assert.deepEqual([...verdict.blocking], ["IPv4 address"]);
        assert.equal(verdict.blocked, true);
    });

    test("mask, hash and unlabelled redactions", async () => {
        const redact = async (overrides: Partial<AiPolicyRegexRule>) =>
            (
                await inspectMessage(
                    compileGuardrails({
                        secrets: null,
                        regex: [pii("EMAIL", "redact", overrides)]
                    }),
                    "😀 a@b.io"
                )
            ).text;
        assert.equal(
            await redact({ redactionStrategy: "mask" }),
            "😀 [EMAIL:******]"
        );
        assert.match(
            await redact({ redactionStrategy: "hash" }),
            /^😀 \[EMAIL:[0-9a-f]{8}\]$/
        );
        assert.equal(await redact({ entityType: "" }), "😀 [REDACTED]");
    });

    test("allowed values are let through whatever their case", async () => {
        const guardrails = compileGuardrails({
            secrets: null,
            regex: [pii("EMAIL", "redact", { allowedValues: ["Me@B.io"] })]
        });
        const { text } = await inspectMessage(guardrails, "me@b.io you@b.io");
        assert.equal(text, "me@b.io [EMAIL]");
    });

    test("overlapping redactions cover both matches", async () => {
        const rule = (name: string, pattern: string) =>
            pii("EMAIL", "redact", { name, pattern, entityType: name });
        const guardrails = compileGuardrails({
            secrets: null,
            regex: [rule("A", "bcd"), rule("B", "abc")]
        });
        const { text } = await inspectMessage(guardrails, "xabcdx");
        assert.equal(text, "x[B]x");
    });

    test("only numbers that could be a card match the card detector", async () => {
        const guardrails = compileGuardrails({
            secrets: null,
            regex: [pii("CREDIT_CARD")]
        });
        for (const card of ["4111 1111 1111 1111", "378282246310005"]) {
            const { text } = await inspectMessage(
                guardrails,
                `pay ${card} now`
            );
            assert.equal(text, "pay [CREDIT_CARD] now");
        }
        for (const other of [
            "1796241732000", // millisecond timestamp
            "4111 1111 1111 1112", // fails Luhn
            "9999999999999995" // passes Luhn, no network starts with 9
        ]) {
            const { text } = await inspectMessage(guardrails, `id ${other}`);
            assert.equal(text, `id ${other}`);
        }
    });

    test("a pattern that backtracks in JavaScript runs in linear time", async () => {
        const guardrails = compileGuardrails({
            secrets: null,
            regex: [pii("EMAIL", "block", { name: "slow", pattern: "(a+)+$" })]
        });
        const { verdict } = await inspectMessage(
            guardrails,
            "a".repeat(50_000) + "b"
        );
        assert.equal(verdict.blocked, false);
    });

    test("a long string is still redacted when it is sent again", async () => {
        const clean = "x ".repeat(500);
        for (let i = 0; i < 2; i++) {
            assert.equal((await inspectMessage(EMAIL, clean)).text, clean);
            const { text } = await inspectMessage(EMAIL, clean + "a@b.io");
            assert.equal(text, clean + "[EMAIL]");
        }
    });
});

describe("secrets", () => {
    // Built at runtime so secret scanners don't flag this file.
    const awsKey = "AKIA" + "Z3MQTR4XW7PNB2QD";

    test("every rule and allowlist compiles", () => {
        const allowlists = [
            ...SECRET_GLOBAL_ALLOWLISTS,
            ...SECRET_RULES.flatMap((r) => r.allowlists ?? [])
        ];
        const patterns = [
            ...SECRET_RULES.map((r) => r.regex),
            ...allowlists.flatMap((a) => a.regexes ?? [])
        ];
        for (const pattern of patterns) {
            assert.doesNotThrow(() => RE2JS.compile(pattern), pattern);
        }
    });

    test("a credential blocks the request and is named", async () => {
        const { verdict } = await inspectMessage(SECRETS, `key ${awsKey}`);
        assert.deepEqual([...verdict.blocking], ["aws-access-token"]);
    });

    test("only the secret itself is redacted", async () => {
        const guardrails = compileGuardrails({
            secrets: { action: "redact" },
            regex: []
        });
        const token = "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc";
        const { text } = await inspectMessage(
            guardrails,
            `STRIPE="${token}" ${awsKey}.`
        );
        assert.equal(
            text,
            'STRIPE="[SECRET:stripe-access-token]" [SECRET:aws-access-token].'
        );
    });

    test("every entry of a Kubernetes secret is redacted", async () => {
        const guardrails = compileGuardrails({
            secrets: { action: "redact" },
            regex: []
        });
        const entries =
            "  username: YWRtaW51c2Vy\n  password: c3VwZXJzZWNyZXRwYXNz\n  pin: MTIz";
        const wrap: ((data: string) => string)[] = [
            (data) => `kind: Secret\ndata:\n${data}`,
            (data) => `data:\n${data}\nkind: Secret\n`,
            (data) => `kind: Secret\ndata:\n${data}\ntype: Opaque\n`
        ];
        for (const manifest of wrap) {
            const { text } = await inspectMessage(
                guardrails,
                manifest(entries)
            );
            assert.equal(text, manifest("  [SECRET:kubernetes-secret-yaml]"));
        }
    });

    test("example keys and placeholders are let through", async () => {
        for (const text of [
            "AKIA" + "IOSFODNN7EXAMPLE",
            "AKIA" + "AAAAAAAAAAAAAAAA"
        ]) {
            const { verdict } = await inspectMessage(SECRETS, `key ${text}`);
            assert.equal(verdict.blocked, false, text);
        }
    });
});

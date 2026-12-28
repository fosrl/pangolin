import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    createPlatformStreamTranslator,
    platformBetaMap,
    renderAnthropicPlatformRequest
} from "@server/lib/aiTranslation/anthropicPlatform";
import { encodeEventStreamEvent } from "@server/lib/aiTranslation/awsEventStream";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
import {
    translateRequest,
    translateResponseBody,
    TranslationError
} from "@server/lib/aiTranslation/translate";

const ctx = {
    upstreamModel: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    providerType: "bedrock",
    defaultMaxTokens: 4096,
    vertex: { project: "proj", location: "us-east5" }
};

// Roughly what Claude Code sends.
const body = {
    model: "claude-sonnet-4-5",
    max_tokens: 32000,
    stream: true,
    system: [
        {
            type: "text",
            text: "You are Claude Code.",
            cache_control: { type: "ephemeral", ttl: "1h", scope: "org" }
        }
    ],
    messages: [
        {
            role: "user",
            content: [
                {
                    type: "text",
                    text: "Fix the bug",
                    cache_control: { type: "ephemeral" }
                }
            ]
        }
    ],
    tools: [{ name: "Bash", input_schema: { type: "object" } }],
    thinking: { type: "enabled", budget_tokens: 4000 },
    metadata: { user_id: "u1" },
    context_management: { edits: [] }
};

const headers = {
    "anthropic-beta":
        "claude-code-20250219,interleaved-thinking-2025-05-14, context-1m-2025-08-07"
};

describe("Anthropic Messages to Bedrock Invoke", () => {
    test("keeps the body and rewrites only the wrapper", () => {
        const { rendered, stream, dropped, droppedBetas } =
            renderAnthropicPlatformRequest({
                platform: "bedrock",
                input: { body, params: {}, path: "/v1/messages", headers },
                ctx,
                betaMap: platformBetaMap("bedrock")
            });
        assert.equal(stream, true);
        assert.equal(
            rendered.path,
            "/model/us.anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke-with-response-stream"
        );
        const out = rendered.body as any;
        assert.equal(out.anthropic_version, "bedrock-2023-05-31");
        assert.equal(out.model, undefined);
        assert.equal(out.stream, undefined);
        assert.deepEqual(out.metadata, { user_id: "u1" });
        assert.deepEqual(out.thinking, body.thinking);
        // No edits Bedrock takes: the field goes.
        assert.equal(out.context_management, undefined);
        assert.deepEqual(out.tools, body.tools);
        // Cache breakpoints stay; scope goes, a 1h TTL stays on Claude 4.5+.
        assert.deepEqual(out.system[0].cache_control, {
            type: "ephemeral",
            ttl: "1h"
        });
        assert.deepEqual(out.messages[0].content[0].cache_control, {
            type: "ephemeral"
        });
        // LiteLLM's Bedrock table has no interleaved-thinking flag.
        assert.deepEqual(out.anthropic_beta, ["context-1m-2025-08-07"]);
        assert.deepEqual(dropped, []);
        assert.deepEqual(droppedBetas, [
            "claude-code-20250219",
            "interleaved-thinking-2025-05-14"
        ]);
    });

    test("betas never cause a rejection, other fields do in strict mode", () => {
        const strict = (b: unknown) =>
            translateRequest({
                clientCapability: "anthropic_messages",
                upstreamCapability: "bedrock_model_invoke",
                input: { body: b, params: {}, path: "/v1/messages", headers },
                ctx,
                dropUnsupportedParams: false
            });
        const ok = strict(body);
        assert.equal(ok.ir, null);
        assert.deepEqual(ok.dropped, [
            "anthropic-beta.claude-code-20250219",
            "anthropic-beta.interleaved-thinking-2025-05-14"
        ]);
        assert.throws(
            () => strict({ ...body, service_tier: "auto" }),
            (e: unknown) =>
                e instanceof TranslationError && /service_tier/.test(e.message)
        );
    });

    test("follows LiteLLM's Bedrock body rules", () => {
        const { rendered, dropped, droppedBetas } =
            renderAnthropicPlatformRequest({
                platform: "bedrock",
                input: {
                    body: {
                        model: "x",
                        max_tokens: 100,
                        messages: [{ role: "user", content: "hi" }],
                        output_format: { type: "json_schema", schema: {} },
                        output_config: { effort: "low" },
                        tools: [
                            {
                                name: "a",
                                input_schema: { type: "object" },
                                eager_input_streaming: true
                            }
                        ],
                        context_management: {
                            edits: [
                                { type: "clear_tool_uses_20250919" },
                                { type: "clear_thinking_20251015" }
                            ]
                        },
                        mcp_servers: []
                    },
                    params: {},
                    path: "/v1/messages",
                    headers: {
                        "anthropic-beta": "advanced-tool-use-2025-11-20"
                    }
                },
                ctx: { ...ctx, upstreamModel: "anthropic.claude-opus-4-6-v1" },
                betaMap: platformBetaMap("bedrock")
            });
        const out = rendered.body as any;
        assert.deepEqual(out.output_config, {
            effort: "low",
            format: { type: "json_schema", schema: {} }
        });
        assert.equal(out.output_format, undefined);
        assert.equal(out.tools[0].eager_input_streaming, undefined);
        assert.deepEqual(out.context_management.edits, [
            { type: "clear_tool_uses_20250919" }
        ]);
        assert.deepEqual(out.anthropic_beta, [
            "tool-search-tool-2025-10-19",
            "effort-2025-11-24",
            "fine-grained-tool-streaming-2025-05-14"
        ]);
        assert.deepEqual(droppedBetas, []);
        assert.deepEqual(dropped, [
            "mcp_servers",
            "context_management.edits.clear_thinking_20251015"
        ]);
    });

    test("drops effort on models without it", () => {
        const { rendered } = renderAnthropicPlatformRequest({
            platform: "vertex",
            input: {
                body: {
                    max_tokens: 100,
                    messages: [{ role: "user", content: "hi" }],
                    output_config: { effort: "low" }
                },
                params: {},
                path: "/v1/messages"
            },
            ctx: { ...ctx, upstreamModel: "claude-haiku-4-5@20251001" },
            betaMap: platformBetaMap("vertex")
        });
        const out = rendered.body as any;
        assert.equal(out.output_config, undefined);
        assert.equal(out.anthropic_beta, undefined);
    });

    test("decodes Bedrock's event stream into Anthropic SSE", () => {
        const events = [
            {
                type: "message_start",
                message: { id: "msg_1", model: "claude-x", usage: {} }
            },
            {
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" }
            },
            {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "Hi" }
            },
            { type: "message_stop" }
        ];
        const bytes = Buffer.concat(
            events.map((e) =>
                encodeEventStreamEvent("chunk", {
                    bytes: Buffer.from(JSON.stringify(e)).toString("base64")
                })
            )
        );
        const translator = createPlatformStreamTranslator(
            "bedrock",
            "claude-sonnet-4-5"
        );
        let text = "";
        for (let i = 0; i < bytes.length; i += 5) {
            text += translator.push(bytes.subarray(i, i + 5)).join("");
        }
        text += translator.end().join("");
        const parser = new SseParser();
        const messages = [...parser.push(text), ...parser.end()];
        assert.deepEqual(
            messages.map((m) => m.event),
            [
                "message_start",
                "content_block_start",
                "content_block_delta",
                "message_stop"
            ]
        );
        const start = JSON.parse(messages[0].data);
        assert.equal(start.message.model, "claude-sonnet-4-5");
        assert.equal(JSON.parse(messages[2].data).delta.text, "Hi");
    });

    test("a non-streaming answer passes through with the client's model", () => {
        const out = translateResponseBody({
            clientCapability: "anthropic_messages",
            upstreamCapability: "bedrock_model_invoke",
            upstreamBody: {
                id: "msg_1",
                type: "message",
                model: "claude-x",
                content: [{ type: "text", text: "hi", citations: [] }]
            },
            ctx: {
                requestedModel: "claude-sonnet-4-5",
                includeUsage: false,
                clientPath: "/v1/messages"
            },
            jsonToolName: null
        }) as any;
        assert.equal(out.model, "claude-sonnet-4-5");
        assert.deepEqual(out.content[0].citations, []);
    });
});

describe("Anthropic Messages to Vertex rawPredict", () => {
    test("keeps stream and metadata, sends betas in the body", () => {
        const { rendered, dropped, droppedBetas } =
            renderAnthropicPlatformRequest({
                platform: "vertex",
                input: { body, params: {}, path: "/v1/messages", headers },
                ctx,
                betaMap: platformBetaMap("vertex")
            });
        assert.equal(
            rendered.path,
            "/v1/projects/proj/locations/us-east5/publishers/anthropic/models/us.anthropic.claude-sonnet-4-5-20250929-v1%3A0:streamRawPredict"
        );
        const out = rendered.body as any;
        assert.equal(out.anthropic_version, "vertex-2023-10-16");
        assert.equal(out.stream, true);
        assert.deepEqual(out.metadata, { user_id: "u1" });
        // Vertex keeps cache_control as sent.
        assert.deepEqual(
            out.system[0].cache_control,
            body.system[0].cache_control
        );
        assert.deepEqual(out.anthropic_beta, [
            "claude-code-20250219",
            "interleaved-thinking-2025-05-14",
            "context-1m-2025-08-07"
        ]);
        assert.equal(rendered.headers["anthropic-beta"], undefined);
        assert.deepEqual(dropped, []);
        assert.deepEqual(droppedBetas, []);
    });

    test("sends header-only betas as a header", () => {
        const { rendered } = renderAnthropicPlatformRequest({
            platform: "vertex",
            input: {
                body,
                params: {},
                path: "/v1/messages",
                headers: {
                    "anthropic-beta":
                        "extended-cache-ttl-2025-04-11,context-1m-2025-08-07"
                }
            },
            ctx,
            betaMap: platformBetaMap("vertex")
        });
        const out = rendered.body as any;
        assert.deepEqual(out.anthropic_beta, ["context-1m-2025-08-07"]);
        assert.equal(
            rendered.headers["anthropic-beta"],
            "extended-cache-ttl-2025-04-11"
        );
    });

    test("passes Vertex's SSE through", () => {
        const translator = createPlatformStreamTranslator("vertex", "claude-a");
        const upstream =
            sseFrame(
                { type: "message_start", message: { model: "claude-b" } },
                "message_start"
            ) +
            ": keep-alive\n\n" +
            sseFrame({ type: "message_stop" }, "message_stop");
        const text =
            translator.push(new TextEncoder().encode(upstream)).join("") +
            translator.end().join("");
        const parser = new SseParser();
        const messages = [...parser.push(text), ...parser.end()];
        assert.equal(messages.length, 2);
        assert.equal(JSON.parse(messages[0].data).message.model, "claude-a");
    });
});

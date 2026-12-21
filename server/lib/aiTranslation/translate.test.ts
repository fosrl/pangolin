import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
    createStreamTranslator,
    StreamNormalizer,
    translateRequest,
    translateResponseBody,
    TranslationError,
    upstreamErrorMessage
} from "@server/lib/aiTranslation/translate";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
import type { IrStreamEvent } from "@server/lib/aiTranslation/ir";
import type { AiCapability } from "@server/lib/aiCapabilities";
import { rewritePathModel } from "@server/lib/aiGatewayPaths";

const ctx = {
    upstreamModel: "upstream-model",
    providerType: "anthropic",
    defaultMaxTokens: 4096
};

function translate(
    client: AiCapability,
    upstream: AiCapability,
    body: unknown,
    opts: { drop?: boolean; providerType?: string } = {}
) {
    return translateRequest({
        clientCapability: client,
        upstreamCapability: upstream,
        input: { body, params: {}, path: "/v1/x" },
        ctx: { ...ctx, providerType: opts.providerType ?? ctx.providerType },
        dropUnsupportedParams: opts.drop ?? true
    });
}

const encoder = new TextEncoder();

/** Feeds `text` to a stream translator in chunks of `size` bytes (0 = whole). */
function runStream(
    client: AiCapability,
    upstream: AiCapability,
    text: string,
    size: number,
    opts: { includeUsage?: boolean; jsonToolName?: string | null } = {}
): string {
    const translator = createStreamTranslator({
        clientCapability: client,
        upstreamCapability: upstream,
        ctx: {
            requestedModel: "client-model",
            includeUsage: opts.includeUsage ?? false,
            clientPath: "/v1/x"
        },
        jsonToolName: opts.jsonToolName ?? null
    });
    const bytes = encoder.encode(text);
    const step = size === 0 ? bytes.length : size;
    let out = "";
    for (let i = 0; i < bytes.length; i += step) {
        for (const piece of translator.push(bytes.subarray(i, i + step))) {
            out +=
                typeof piece === "string"
                    ? piece
                    : Buffer.from(piece).toString();
        }
    }
    for (const piece of translator.end()) {
        out +=
            typeof piece === "string" ? piece : Buffer.from(piece).toString();
    }
    return out;
}

function sseJson(text: string): any[] {
    const parser = new SseParser();
    return [...parser.push(text), ...parser.end()]
        .filter((m) => m.data !== "[DONE]")
        .map((m) => JSON.parse(m.data));
}

/** Drops fields that are random per run (ids, timestamps). */
function stable(events: any[]): any[] {
    return JSON.parse(
        JSON.stringify(events, (key, value) =>
            key === "id" || key === "created" ? undefined : value
        )
    );
}

describe("OpenAI Chat request to Anthropic Messages", () => {
    const body = {
        model: "gpt-4o",
        messages: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "What's the weather in Paris?" },
            {
                role: "assistant",
                content: null,
                tool_calls: [
                    {
                        id: "call_1",
                        type: "function",
                        function: {
                            name: "get_weather",
                            arguments: '{"city":"Paris"}'
                        }
                    }
                ]
            },
            { role: "tool", tool_call_id: "call_1", content: "18C, sunny" },
            {
                role: "user",
                content: [
                    { type: "text", text: "And this?" },
                    {
                        type: "image_url",
                        image_url: { url: "data:image/png;base64,AAAA" }
                    }
                ]
            }
        ],
        tools: [
            {
                type: "function",
                function: {
                    name: "get_weather",
                    description: "Weather",
                    parameters: { type: "object", properties: {} }
                }
            }
        ],
        temperature: 1.5,
        stop: "END",
        stream: true
    };

    test("maps system, tool calls, tool results and images", () => {
        const { rendered } = translate(
            "openai_chat",
            "anthropic_messages",
            body
        );
        const out = rendered.body as any;
        assert.equal(rendered.path, "/v1/messages");
        assert.equal(rendered.headers["anthropic-version"], "2023-06-01");
        assert.equal(out.model, "upstream-model");
        assert.deepEqual(out.system, [{ type: "text", text: "Be brief." }]);
        assert.equal(out.max_tokens, 4096);
        assert.equal(out.temperature, 1, "clamped to Anthropic's range");
        assert.deepEqual(out.stop_sequences, ["END"]);
        assert.equal(out.stream, true);
        assert.deepEqual(out.messages[1], {
            role: "assistant",
            content: [
                {
                    type: "tool_use",
                    id: "call_1",
                    name: "get_weather",
                    input: { city: "Paris" }
                }
            ]
        });
        // The tool result and the next user turn merge into one user
        // message, tool_result first.
        assert.equal(out.messages.length, 3);
        assert.equal(out.messages[2].role, "user");
        assert.deepEqual(out.messages[2].content[0], {
            type: "tool_result",
            tool_use_id: "call_1",
            content: [{ type: "text", text: "18C, sunny" }]
        });
        assert.deepEqual(out.messages[2].content[2], {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AAAA" }
        });
        assert.deepEqual(out.tools, [
            {
                name: "get_weather",
                description: "Weather",
                input_schema: { type: "object", properties: {} }
            }
        ]);
    });

    test("rejects unsupported params when dropping is off", () => {
        assert.throws(
            () =>
                translate(
                    "openai_chat",
                    "anthropic_messages",
                    { ...body, logprobs: true, seed: 3 },
                    { drop: false }
                ),
            (error: unknown) =>
                error instanceof TranslationError &&
                error.status === 400 &&
                /logprobs/.test(error.message) &&
                /seed/.test(error.message)
        );
    });

    test("drops unsupported params when dropping is on", () => {
        const { dropped } = translate("openai_chat", "anthropic_messages", {
            ...body,
            logprobs: true
        });
        assert.deepEqual(dropped, ["logprobs"]);
    });

    test("reasoning effort becomes a thinking budget below max_tokens", () => {
        const { rendered } = translate("openai_chat", "anthropic_messages", {
            ...body,
            messages: [{ role: "user", content: "Think hard" }],
            reasoning_effort: "high",
            max_completion_tokens: 10000
        });
        const out = rendered.body as any;
        assert.equal(out.max_tokens, 10000);
        assert.deepEqual(out.thinking, {
            type: "enabled",
            budget_tokens: 10000 - 1024
        });
        assert.equal(out.temperature, undefined);
    });

    test("thinking stays off mid tool loop when history has none", () => {
        // `body` ends with a tool result answering an assistant turn that
        // has no thinking block, which Anthropic rejects with thinking on.
        const { rendered } = translate("openai_chat", "anthropic_messages", {
            ...body,
            reasoning_effort: "high"
        });
        assert.equal((rendered.body as any).thinking, undefined);
    });

    test("newer Claude models get adaptive thinking with an effort level", () => {
        const { rendered } = translateRequest({
            clientCapability: "openai_chat",
            upstreamCapability: "anthropic_messages",
            input: {
                body: {
                    model: "x",
                    messages: [{ role: "user", content: "hi" }],
                    reasoning_effort: "low"
                },
                params: {},
                path: "/v1/chat/completions"
            },
            ctx: { ...ctx, upstreamModel: "claude-opus-4-6" },
            dropUnsupportedParams: true
        });
        const out = rendered.body as any;
        assert.deepEqual(out.thinking, { type: "adaptive" });
        assert.deepEqual(out.output_config, { effort: "low" });
    });

    test("cache_control on content parts and tools is carried over", () => {
        const { rendered } = translate("openai_chat", "anthropic_messages", {
            model: "x",
            messages: [
                {
                    role: "system",
                    content: [
                        {
                            type: "text",
                            text: "Long instructions",
                            cache_control: { type: "ephemeral", ttl: "1h" }
                        }
                    ]
                },
                {
                    role: "user",
                    content: [
                        {
                            type: "text",
                            text: "Question",
                            cache_control: { type: "ephemeral" }
                        }
                    ]
                }
            ],
            tools: [
                {
                    type: "function",
                    function: { name: "f", parameters: { type: "object" } },
                    cache_control: { type: "ephemeral" }
                }
            ]
        });
        const out = rendered.body as any;
        assert.deepEqual(out.system[0].cache_control, {
            type: "ephemeral",
            ttl: "1h"
        });
        assert.deepEqual(out.messages[0].content[0].cache_control, {
            type: "ephemeral"
        });
        assert.deepEqual(out.tools[0].cache_control, { type: "ephemeral" });
    });
});

describe("Anthropic Messages request to OpenAI Chat", () => {
    const body = {
        model: "claude-sonnet-4-5",
        max_tokens: 1024,
        system: [{ type: "text", text: "You are terse." }],
        messages: [
            { role: "user", content: "List files" },
            {
                role: "assistant",
                content: [
                    { type: "thinking", thinking: "hmm", signature: "sig" },
                    { type: "text", text: "Calling ls." },
                    {
                        type: "tool_use",
                        id: "toolu_1",
                        name: "ls",
                        input: { path: "." }
                    }
                ]
            },
            {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "toolu_1",
                        content: "a.txt"
                    },
                    { type: "text", text: "Thanks" }
                ]
            }
        ],
        tools: [
            {
                name: "ls",
                input_schema: { type: "object" }
            },
            { type: "web_search_20250305", name: "web_search" }
        ],
        tool_choice: { type: "any", disable_parallel_tool_use: true },
        stream: true
    };

    test("maps history into OpenAI messages", () => {
        const { rendered, dropped } = translate(
            "anthropic_messages",
            "openai_chat",
            body,
            { providerType: "openai" }
        );
        const out = rendered.body as any;
        assert.equal(rendered.path, "/v1/chat/completions");
        assert.deepEqual(out.messages, [
            { role: "system", content: "You are terse." },
            { role: "user", content: "List files" },
            {
                role: "assistant",
                content: "Calling ls.",
                tool_calls: [
                    {
                        id: "toolu_1",
                        type: "function",
                        function: { name: "ls", arguments: '{"path":"."}' }
                    }
                ]
            },
            { role: "tool", tool_call_id: "toolu_1", content: "a.txt" },
            { role: "user", content: "Thanks" }
        ]);
        assert.equal(out.max_completion_tokens, 1024);
        assert.equal(out.tool_choice, "required");
        assert.equal(out.parallel_tool_calls, false);
        assert.deepEqual(out.stream_options, { include_usage: true });
        assert.equal(out.tools.length, 1);
        assert.deepEqual(dropped, ["tools.web_search_20250305"]);
    });

    test("custom OpenAI-compatible providers get max_tokens", () => {
        const { rendered } = translate(
            "anthropic_messages",
            "openai_chat",
            body,
            { providerType: "custom" }
        );
        assert.equal((rendered.body as any).max_tokens, 1024);
    });
});

describe("json_schema emulation on Anthropic", () => {
    const body = {
        model: "gpt-4o",
        messages: [{ role: "user", content: "Give me a person" }],
        response_format: {
            type: "json_schema",
            json_schema: {
                name: "person",
                schema: {
                    type: "object",
                    properties: { name: { type: "string" } }
                }
            }
        }
    };

    test("becomes a forced tool call", () => {
        const { rendered, jsonToolName } = translate(
            "openai_chat",
            "anthropic_messages",
            body
        );
        const out = rendered.body as any;
        assert.equal(jsonToolName, "json_response");
        assert.equal(out.tools[0].name, "json_response");
        assert.deepEqual(out.tools[0].input_schema, {
            type: "object",
            properties: { name: { type: "string" } }
        });
        assert.deepEqual(out.tool_choice, {
            type: "tool",
            name: "json_response"
        });
    });

    test("the tool call comes back as JSON text", () => {
        const response = translateResponseBody({
            clientCapability: "openai_chat",
            upstreamCapability: "anthropic_messages",
            upstreamBody: {
                id: "msg_1",
                type: "message",
                role: "assistant",
                model: "claude",
                content: [
                    {
                        type: "tool_use",
                        id: "toolu_1",
                        name: "json_response",
                        input: { name: "Ada" }
                    }
                ],
                stop_reason: "tool_use",
                usage: { input_tokens: 10, output_tokens: 5 }
            },
            ctx: {
                requestedModel: "gpt-4o",
                includeUsage: false,
                clientPath: "/v1/chat/completions"
            },
            jsonToolName: "json_response"
        }) as any;
        assert.equal(response.choices[0].message.content, '{"name":"Ada"}');
        assert.equal(response.choices[0].message.tool_calls, undefined);
        assert.equal(response.choices[0].finish_reason, "stop");
        assert.equal(response.model, "gpt-4o");
    });

    test("the streamed tool call comes back as JSON text", () => {
        const upstream = [
            sseFrame(
                {
                    type: "message_start",
                    message: {
                        id: "msg_1",
                        model: "claude",
                        usage: { input_tokens: 3 }
                    }
                },
                "message_start"
            ),
            sseFrame(
                {
                    type: "content_block_start",
                    index: 0,
                    content_block: {
                        type: "tool_use",
                        id: "t",
                        name: "json_response",
                        input: {}
                    }
                },
                "content_block_start"
            ),
            sseFrame(
                {
                    type: "content_block_delta",
                    index: 0,
                    delta: {
                        type: "input_json_delta",
                        partial_json: '{"name":'
                    }
                },
                "content_block_delta"
            ),
            sseFrame(
                {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "input_json_delta", partial_json: '"Ada"}' }
                },
                "content_block_delta"
            ),
            sseFrame(
                { type: "content_block_stop", index: 0 },
                "content_block_stop"
            ),
            sseFrame(
                {
                    type: "message_delta",
                    delta: { stop_reason: "tool_use" },
                    usage: { output_tokens: 4 }
                },
                "message_delta"
            ),
            sseFrame({ type: "message_stop" }, "message_stop")
        ].join("");
        const chunks = sseJson(
            runStream("openai_chat", "anthropic_messages", upstream, 0, {
                jsonToolName: "json_response"
            })
        );
        const content = chunks
            .map((c) => c.choices[0]?.delta?.content ?? "")
            .join("");
        assert.equal(content, '{"name":"Ada"}');
        assert.ok(chunks.every((c) => !c.choices[0]?.delta?.tool_calls));
        assert.equal(
            chunks[chunks.length - 1].choices[0].finish_reason,
            "stop"
        );
    });
});

const anthropicStream = [
    sseFrame(
        {
            type: "message_start",
            message: {
                id: "msg_abc",
                type: "message",
                role: "assistant",
                model: "claude-sonnet",
                content: [],
                usage: {
                    input_tokens: 25,
                    cache_read_input_tokens: 5,
                    output_tokens: 1
                }
            }
        },
        "message_start"
    ),
    sseFrame({ type: "ping" }, "ping"),
    sseFrame(
        {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" }
        },
        "content_block_start"
    ),
    sseFrame(
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Hello" }
        },
        "content_block_delta"
    ),
    sseFrame(
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: " world" }
        },
        "content_block_delta"
    ),
    sseFrame({ type: "content_block_stop", index: 0 }, "content_block_stop"),
    sseFrame(
        {
            type: "content_block_start",
            index: 1,
            content_block: {
                type: "tool_use",
                id: "toolu_9",
                name: "ls",
                input: {}
            }
        },
        "content_block_start"
    ),
    sseFrame(
        {
            type: "content_block_delta",
            index: 1,
            delta: { type: "input_json_delta", partial_json: '{"pa' }
        },
        "content_block_delta"
    ),
    sseFrame(
        {
            type: "content_block_delta",
            index: 1,
            delta: { type: "input_json_delta", partial_json: 'th":"/tmp"}' }
        },
        "content_block_delta"
    ),
    sseFrame({ type: "content_block_stop", index: 1 }, "content_block_stop"),
    sseFrame(
        {
            type: "message_delta",
            delta: { stop_reason: "tool_use", stop_sequence: null },
            usage: { output_tokens: 12 }
        },
        "message_delta"
    ),
    sseFrame({ type: "message_stop" }, "message_stop")
].join("");

describe("Anthropic stream to OpenAI Chat stream", () => {
    test("chunk boundaries don't change the output", () => {
        const whole = stable(
            sseJson(
                runStream(
                    "openai_chat",
                    "anthropic_messages",
                    anthropicStream,
                    0
                )
            )
        );
        for (const size of [1, 7]) {
            assert.deepEqual(
                stable(
                    sseJson(
                        runStream(
                            "openai_chat",
                            "anthropic_messages",
                            anthropicStream,
                            size
                        )
                    )
                ),
                whole,
                `chunk size ${size}`
            );
        }
    });

    test("carries text, the tool call, the finish reason and usage", () => {
        const raw = runStream(
            "openai_chat",
            "anthropic_messages",
            anthropicStream,
            0,
            {
                includeUsage: true
            }
        );
        assert.ok(raw.trimEnd().endsWith("data: [DONE]"));
        const chunks = sseJson(raw);
        assert.equal(chunks[0].choices[0].delta.role, "assistant");
        assert.ok(chunks.every((c) => c.model === "client-model"));
        const text = chunks
            .map((c) => c.choices[0]?.delta?.content ?? "")
            .join("");
        assert.equal(text, "Hello world");
        const calls = chunks.flatMap(
            (c) => c.choices[0]?.delta?.tool_calls ?? []
        );
        assert.equal(calls[0].id, "toolu_9");
        assert.equal(calls[0].function.name, "ls");
        const args = calls.map((c: any) => c.function.arguments).join("");
        assert.deepEqual(JSON.parse(args), { path: "/tmp" });
        const finish = chunks.find((c) => c.choices[0]?.finish_reason);
        assert.equal(finish.choices[0].finish_reason, "tool_calls");
        const usage = chunks[chunks.length - 1];
        assert.deepEqual(usage.choices, []);
        assert.equal(usage.usage.prompt_tokens, 30);
        assert.equal(usage.usage.completion_tokens, 12);
        assert.equal(usage.usage.prompt_tokens_details.cached_tokens, 5);
    });

    test("no usage chunk unless the client asked for it", () => {
        const chunks = sseJson(
            runStream("openai_chat", "anthropic_messages", anthropicStream, 0)
        );
        assert.ok(chunks.every((c) => c.choices.length > 0));
    });
});

const openAiStream = [
    {
        id: "c1",
        model: "gpt-4o",
        choices: [{ index: 0, delta: { role: "assistant", content: "" } }]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [{ index: 0, delta: { content: "Let me check" } }]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [
            {
                index: 0,
                delta: {
                    tool_calls: [
                        {
                            index: 0,
                            id: "call_a",
                            type: "function",
                            function: { name: "f", arguments: "" }
                        }
                    ]
                }
            }
        ]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [
            {
                index: 0,
                delta: {
                    tool_calls: [{ index: 0, function: { arguments: '{"x":' } }]
                }
            }
        ]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [
            {
                index: 0,
                delta: {
                    tool_calls: [
                        {
                            index: 1,
                            id: "call_b",
                            type: "function",
                            function: { name: "g", arguments: "{}" }
                        }
                    ]
                }
            }
        ]
    },
    // Arguments for the first call arrive after the second call started.
    {
        id: "c1",
        model: "gpt-4o",
        choices: [
            {
                index: 0,
                delta: {
                    tool_calls: [{ index: 0, function: { arguments: "1}" } }]
                }
            }
        ]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
    },
    {
        id: "c1",
        model: "gpt-4o",
        choices: [],
        usage: {
            prompt_tokens: 50,
            completion_tokens: 20,
            prompt_tokens_details: { cached_tokens: 10 }
        }
    }
]
    .map((c) => sseFrame(c))
    .join("")
    .concat("data: [DONE]\n\n");

describe("OpenAI Chat stream to Anthropic stream", () => {
    test("produces sequential blocks with whole tool calls", () => {
        const events = sseJson(
            runStream("anthropic_messages", "openai_chat", openAiStream, 0)
        );
        const types = events.map((e) => e.type);
        assert.deepEqual(types, [
            "message_start",
            "content_block_start",
            "content_block_delta",
            "content_block_stop",
            // call_a streams live, in the two pieces it arrived in.
            "content_block_start",
            "content_block_delta",
            "content_block_delta",
            "content_block_stop",
            // call_b started while call_a was open: held, then sent whole.
            "content_block_start",
            "content_block_delta",
            "content_block_stop",
            "message_delta",
            "message_stop"
        ]);
        assert.equal(events[0].message.model, "client-model");
        assert.equal(events[2].delta.text, "Let me check");
        assert.deepEqual(events[4].content_block, {
            type: "tool_use",
            id: "call_a",
            name: "f",
            input: {}
        });
        assert.equal(events[4].index, 1);
        assert.deepEqual(
            JSON.parse(
                events[5].delta.partial_json + events[6].delta.partial_json
            ),
            { x: 1 }
        );
        assert.equal(events[8].content_block.name, "g");
        assert.equal(events[8].index, 2);
        assert.equal(events[9].delta.partial_json, "{}");
        assert.equal(events[11].delta.stop_reason, "tool_use");
        assert.deepEqual(events[11].usage, {
            input_tokens: 40,
            output_tokens: 20,
            cache_read_input_tokens: 10,
            cache_creation_input_tokens: 0
        });
    });

    test("chunk boundaries don't change the output", () => {
        const whole = stable(
            sseJson(
                runStream("anthropic_messages", "openai_chat", openAiStream, 0)
            )
        );
        for (const size of [1, 7]) {
            assert.deepEqual(
                stable(
                    sseJson(
                        runStream(
                            "anthropic_messages",
                            "openai_chat",
                            openAiStream,
                            size
                        )
                    )
                ),
                whole
            );
        }
    });
});

describe("StreamNormalizer", () => {
    test("synthesizes start, finish and end for a bare stream", () => {
        const n = new StreamNormalizer();
        const events: IrStreamEvent[] = [
            ...n.push({
                type: "block_delta",
                index: 5,
                delta: { type: "text", text: "hi" }
            }),
            ...n.end()
        ];
        assert.deepEqual(
            events.map((e) => e.type),
            [
                "start",
                "block_start",
                "block_delta",
                "block_stop",
                "finish",
                "end"
            ]
        );
        const finish = events.find((e) => e.type === "finish");
        assert.equal(
            finish?.type === "finish" && finish.stopReason,
            "end_turn"
        );
    });

    test("merges usage reported in several events", () => {
        const n = new StreamNormalizer();
        n.push({ type: "start", usage: { inputTokens: 10 } });
        n.push({
            type: "finish",
            stopReason: "end_turn",
            usage: { outputTokens: 3 }
        });
        n.push({
            type: "usage",
            usage: { outputTokens: 7, cacheReadTokens: 2 }
        });
        const finish = n.end().find((e) => e.type === "finish");
        assert.deepEqual(finish?.type === "finish" && finish.usage, {
            inputTokens: 10,
            outputTokens: 7,
            cacheReadTokens: 2,
            cacheWriteTokens: 0,
            reasoningTokens: 0
        });
    });

    test("an error ends the stream", () => {
        const n = new StreamNormalizer();
        const events = [
            ...n.push({ type: "error", message: "overloaded" }),
            ...n.push({
                type: "block_delta",
                index: 0,
                delta: { type: "text", text: "x" }
            }),
            ...n.end()
        ];
        assert.deepEqual(
            events.map((e) => e.type),
            ["start", "error"]
        );
    });
});

describe("non-streaming responses", () => {
    test("OpenAI Chat response to Anthropic", () => {
        const out = translateResponseBody({
            clientCapability: "anthropic_messages",
            upstreamCapability: "openai_chat",
            upstreamBody: {
                id: "chatcmpl-1",
                model: "gpt-4o",
                choices: [
                    {
                        index: 0,
                        message: {
                            role: "assistant",
                            content: "Sure",
                            tool_calls: [
                                {
                                    id: "call_1",
                                    type: "function",
                                    function: {
                                        name: "f",
                                        arguments: '{"a":1}'
                                    }
                                }
                            ]
                        },
                        finish_reason: "tool_calls"
                    }
                ],
                usage: {
                    prompt_tokens: 20,
                    completion_tokens: 8,
                    prompt_tokens_details: { cached_tokens: 4 }
                }
            },
            ctx: {
                requestedModel: "claude-x",
                includeUsage: false,
                clientPath: "/v1/messages"
            },
            jsonToolName: null
        }) as any;
        assert.equal(out.type, "message");
        assert.equal(out.model, "claude-x");
        assert.deepEqual(out.content, [
            { type: "text", text: "Sure" },
            { type: "tool_use", id: "call_1", name: "f", input: { a: 1 } }
        ]);
        assert.equal(out.stop_reason, "tool_use");
        assert.deepEqual(out.usage, {
            input_tokens: 16,
            output_tokens: 8,
            cache_read_input_tokens: 4,
            cache_creation_input_tokens: 0
        });
    });
});

describe("upstreamErrorMessage", () => {
    test("reads the common error shapes", () => {
        assert.equal(
            upstreamErrorMessage(400, '{"error":{"message":"bad model"}}'),
            "bad model"
        );
        assert.equal(
            upstreamErrorMessage(
                400,
                '{"type":"error","error":{"type":"x","message":"too long"}}'
            ),
            "too long"
        );
        assert.equal(
            upstreamErrorMessage(403, '{"Message":"denied"}'),
            "denied"
        );
        assert.equal(
            upstreamErrorMessage(500, "<html>oops</html>"),
            "Provider returned HTTP 500"
        );
    });
});

describe("rewritePathModel", () => {
    test("rewrites Bedrock and Gemini path models", () => {
        assert.equal(
            rewritePathModel(
                "/model/claude/invoke",
                "claude",
                "anthropic.claude-v2:1"
            ),
            "/model/anthropic.claude-v2%3A1/invoke"
        );
        assert.equal(
            rewritePathModel(
                "/v1beta/models/fast:streamGenerateContent?alt=sse",
                "fast",
                "gemini-2.5-flash"
            ),
            "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
        );
        assert.equal(rewritePathModel("/v1/x", "a", "a"), "/v1/x");
    });
});

describe("structured output and thinking", () => {
    const schemaBody = {
        model: "x",
        messages: [{ role: "user", content: "Give me a person" }],
        response_format: {
            type: "json_schema",
            json_schema: {
                name: "person",
                schema: {
                    type: "object",
                    properties: {
                        name: { type: "string", minLength: 1 },
                        pets: {
                            type: "array",
                            items: { oneOf: [{ type: "string" }] },
                            minItems: 2
                        }
                    }
                }
            }
        }
    };

    const render = (
        model: string,
        body: unknown,
        upstream = "anthropic_messages"
    ) =>
        translateRequest({
            clientCapability: "openai_chat",
            upstreamCapability: upstream as AiCapability,
            input: { body, params: {}, path: "/v1/chat/completions" },
            ctx: {
                ...ctx,
                upstreamModel: model,
                vertex: { project: "p", location: "l" }
            },
            dropUnsupportedParams: true
        });

    test("newer Claude models use native structured output", () => {
        const { rendered, jsonToolName } = render(
            "claude-sonnet-4-5",
            schemaBody
        );
        const out = rendered.body as any;
        assert.equal(jsonToolName, null);
        assert.equal(out.tools, undefined);
        assert.deepEqual(out.output_config.format, {
            type: "json_schema",
            schema: {
                type: "object",
                properties: {
                    name: { type: "string", description: "(minLength: 1)" },
                    pets: {
                        type: "array",
                        items: { anyOf: [{ type: "string" }] },
                        description: "(minItems: 2)"
                    }
                },
                additionalProperties: false
            }
        });
    });

    test("older models emulate with a tool, newer ones are native on every platform", () => {
        assert.equal(
            render("claude-3-5-sonnet", schemaBody).jsonToolName,
            "json_response"
        );
        const vertex = render(
            "claude-sonnet-4-5",
            schemaBody,
            "google_raw_predict"
        );
        assert.equal(vertex.jsonToolName, null);
        assert.equal(
            (vertex.rendered.body as any).output_config.format.type,
            "json_schema"
        );
    });

    test("a schema with an open object uses the tool", () => {
        const open = {
            ...schemaBody,
            response_format: {
                type: "json_schema",
                json_schema: {
                    name: "x",
                    schema: { type: "object", additionalProperties: true }
                }
            }
        };
        assert.equal(
            render("claude-sonnet-4-5", open).jsonToolName,
            "json_response"
        );
    });

    test("with thinking on, the emulation tool is asked for, not forced", () => {
        const { rendered } = render("claude-3-7-sonnet", {
            ...schemaBody,
            reasoning_effort: "low"
        });
        const out = rendered.body as any;
        assert.equal(out.tool_choice, undefined);
        assert.equal(out.thinking.type, "enabled");
        assert.match(out.system[out.system.length - 1].text, /json_response/);
    });
});

describe("prompt caching on Bedrock Converse", () => {
    test("cache_control becomes cachePoint blocks for Claude", () => {
        const { rendered } = translateRequest({
            clientCapability: "openai_chat",
            upstreamCapability: "bedrock_converse",
            input: {
                body: {
                    model: "x",
                    messages: [
                        {
                            role: "system",
                            content: "Long instructions",
                            cache_control: { type: "ephemeral" }
                        },
                        {
                            role: "user",
                            content: [
                                {
                                    type: "text",
                                    text: "Question",
                                    cache_control: { type: "ephemeral" }
                                }
                            ]
                        }
                    ]
                },
                params: {},
                path: "/v1/chat/completions"
            },
            ctx: { ...ctx, upstreamModel: "anthropic.claude-sonnet-4-5-v1:0" },
            dropUnsupportedParams: true
        });
        const out = rendered.body as any;
        assert.deepEqual(out.system, [
            { text: "Long instructions" },
            { cachePoint: { type: "default" } }
        ]);
        assert.deepEqual(out.messages[0].content, [
            { text: "Question" },
            { cachePoint: { type: "default" } }
        ]);
    });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    bedrockConverseClient,
    bedrockConverseUpstream
} from "./bedrockConverse";
import { openAiChatClient } from "./openaiChat";
import {
    EventStreamDecoder,
    encodeEventStreamEvent,
    encodeEventStreamMessage
} from "@server/lib/aiTranslation/awsEventStream";
import type {
    IrRequest,
    IrResponse,
    IrStreamEvent
} from "@server/lib/aiTranslation/ir";
import { emptyIrUsage } from "@server/lib/aiTranslation/ir";
import type { RenderRequestContext } from "@server/lib/aiTranslation/types";

const PNG = "iVBORw0KGgo=";
const PDF = "JVBERi0xLjQ=";

const claudeCtx: RenderRequestContext = {
    upstreamModel: "us.anthropic.claude-sonnet-4-20250514-v1:0",
    providerType: "bedrock",
    defaultMaxTokens: 4096
};

const novaCtx: RenderRequestContext = {
    upstreamModel: "amazon.nova-pro-v1:0",
    providerType: "bedrock",
    defaultMaxTokens: 4096
};

function parse(body: unknown, stream = false): IrRequest {
    return bedrockConverseClient.parseRequest({
        body,
        params: { model: "us.anthropic.claude-sonnet-4-20250514-v1:0" },
        path: stream
            ? "/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse-stream"
            : "/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse"
    });
}

function baseIr(overrides: Partial<IrRequest>): IrRequest {
    return {
        model: "m",
        system: [],
        messages: [],
        stream: false,
        ignoredParams: [],
        ...overrides
    };
}

const toolHistoryBody = {
    system: [{ text: "Be brief." }, { cachePoint: { type: "default" } }],
    messages: [
        {
            role: "user",
            content: [
                { text: "Weather in Paris? See image." },
                { image: { format: "png", source: { bytes: PNG } } },
                {
                    document: {
                        format: "pdf",
                        name: "report",
                        source: { bytes: PDF }
                    }
                },
                { cachePoint: { type: "default" } }
            ]
        },
        {
            role: "assistant",
            content: [
                {
                    reasoningContent: {
                        reasoningText: {
                            text: "Use the tool.",
                            signature: "sig1"
                        }
                    }
                },
                {
                    toolUse: {
                        toolUseId: "tooluse_1",
                        name: "get_weather",
                        input: { city: "Paris" }
                    }
                }
            ]
        },
        {
            role: "user",
            content: [
                {
                    toolResult: {
                        toolUseId: "tooluse_1",
                        content: [{ text: "Sunny" }],
                        status: "error"
                    }
                }
            ]
        }
    ],
    toolConfig: {
        tools: [
            {
                toolSpec: {
                    name: "get_weather",
                    description: "Get weather",
                    inputSchema: {
                        json: {
                            type: "object",
                            properties: { city: { type: "string" } }
                        }
                    }
                }
            }
        ],
        toolChoice: { auto: {} }
    },
    inferenceConfig: {
        maxTokens: 512,
        temperature: 0.5,
        topP: 0.9,
        stopSequences: ["END"]
    },
    additionalModelRequestFields: { top_k: 40 }
};

test("parses a Converse request with tool history, image, document and thinking", () => {
    const ir = parse(toolHistoryBody, true);
    assert.equal(ir.model, "us.anthropic.claude-sonnet-4-20250514-v1:0");
    assert.equal(ir.stream, true);
    // Each cachePoint marks the block before it.
    assert.deepEqual(ir.system, [
        { type: "text", text: "Be brief.", cache: {} }
    ]);
    assert.deepEqual(ir.messages[0].content, [
        { type: "text", text: "Weather in Paris? See image." },
        {
            type: "image",
            source: { kind: "base64", mediaType: "image/png", data: PNG }
        },
        {
            type: "document",
            source: { kind: "base64", mediaType: "application/pdf", data: PDF },
            filename: "report",
            cache: {}
        }
    ]);
    assert.deepEqual(ir.messages[1].content, [
        { type: "thinking", text: "Use the tool.", signature: "sig1" },
        {
            type: "tool_use",
            id: "tooluse_1",
            name: "get_weather",
            input: { city: "Paris" }
        }
    ]);
    assert.deepEqual(ir.messages[2].content, [
        {
            type: "tool_result",
            toolUseId: "tooluse_1",
            content: [{ type: "text", text: "Sunny" }],
            isError: true
        }
    ]);
    assert.equal(ir.tools?.[0].name, "get_weather");
    assert.deepEqual(ir.toolChoice, { type: "auto" });
    assert.equal(ir.maxTokens, 512);
    assert.equal(ir.temperature, 0.5);
    assert.equal(ir.topP, 0.9);
    assert.equal(ir.topK, 40);
    assert.deepEqual(ir.stop, ["END"]);
    assert.deepEqual(ir.ignoredParams, []);
});

test("parse -> render round-trips a Converse request to Claude", () => {
    const ir = parse(toolHistoryBody);
    const rendered = bedrockConverseUpstream.renderRequest(ir, claudeCtx);
    assert.equal(
        rendered.path,
        "/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse"
    );
    assert.deepEqual(rendered.dropped, []);
    assert.deepEqual(rendered.body, {
        system: [{ text: "Be brief." }, { cachePoint: { type: "default" } }],
        messages: [
            {
                role: "user",
                content: [
                    { text: "Weather in Paris? See image." },
                    { image: { format: "png", source: { bytes: PNG } } },
                    {
                        document: {
                            format: "pdf",
                            name: "report",
                            source: { bytes: PDF }
                        }
                    },
                    { cachePoint: { type: "default" } }
                ]
            },
            {
                role: "assistant",
                content: [
                    {
                        reasoningContent: {
                            reasoningText: {
                                text: "Use the tool.",
                                signature: "sig1"
                            }
                        }
                    },
                    {
                        toolUse: {
                            toolUseId: "tooluse_1",
                            name: "get_weather",
                            input: { city: "Paris" }
                        }
                    }
                ]
            },
            {
                role: "user",
                content: [
                    {
                        toolResult: {
                            toolUseId: "tooluse_1",
                            content: [{ text: "Sunny" }],
                            status: "error"
                        }
                    }
                ]
            }
        ],
        inferenceConfig: {
            maxTokens: 512,
            temperature: 0.5,
            topP: 0.9,
            stopSequences: ["END"]
        },
        toolConfig: {
            tools: toolHistoryBody.toolConfig.tools,
            toolChoice: { auto: {} }
        },
        additionalModelRequestFields: { top_k: 40 }
    });
});

test("parses tool choices, json tool results and Claude thinking fields", () => {
    const ir = parse({
        messages: [
            {
                role: "user",
                content: [
                    {
                        toolResult: {
                            toolUseId: "t",
                            content: [{ json: { a: 1 } }]
                        }
                    },
                    { guardContent: { text: { text: "x" } } }
                ]
            }
        ],
        toolConfig: { tools: [], toolChoice: { tool: { name: "f" } } },
        additionalModelRequestFields: {
            thinking: { type: "enabled", budget_tokens: 2000 },
            anthropic_beta: ["x"]
        },
        guardrailConfig: { guardrailIdentifier: "g" },
        requestMetadata: { k: "v" }
    });
    assert.deepEqual(ir.messages[0].content, [
        {
            type: "tool_result",
            toolUseId: "t",
            content: [{ type: "text", text: '{"a":1}' }],
            isError: undefined
        }
    ]);
    assert.deepEqual(ir.toolChoice, { type: "tool", name: "f" });
    assert.deepEqual(ir.reasoning, {
        enabled: true,
        budgetTokens: 2000,
        effort: undefined
    });
    assert.deepEqual(ir.ignoredParams.sort(), [
        "additionalModelRequestFields.anthropic_beta",
        "content.guardContent",
        "guardrailConfig"
    ]);
});

test("rejects a body without messages", () => {
    assert.throws(() => parse({}), /messages/);
});

test("merges consecutive same-role messages and starts with a user turn", () => {
    const rendered = bedrockConverseUpstream.renderRequest(
        baseIr({
            messages: [
                { role: "assistant", content: [{ type: "text", text: "Hi" }] },
                { role: "user", content: [{ type: "text", text: "a" }] },
                {
                    role: "user",
                    content: [
                        { type: "text", text: "" },
                        {
                            type: "image",
                            source: { kind: "url", url: "https://x/y.png" }
                        }
                    ]
                },
                {
                    role: "user",
                    content: [
                        { type: "text", text: "b" },
                        {
                            type: "tool_result",
                            toolUseId: "call.1",
                            content: []
                        }
                    ]
                },
                {
                    role: "assistant",
                    content: [{ type: "thinking", text: "unsigned" }]
                },
                { role: "assistant", content: [{ type: "text", text: "c" }] }
            ]
        }),
        novaCtx
    );
    const body = rendered.body as Record<string, any>;
    assert.deepEqual(body.messages, [
        { role: "user", content: [{ text: "." }] },
        { role: "assistant", content: [{ text: "Hi" }] },
        {
            role: "user",
            content: [
                {
                    toolResult: {
                        toolUseId: "call_1",
                        content: [{ text: "." }]
                    }
                },
                { text: "a" },
                { text: "b" }
            ]
        },
        { role: "assistant", content: [{ text: "c" }] }
    ]);
    assert.deepEqual(rendered.dropped, ["image_url"]);
    // A toolResult in history needs a toolConfig even with no tools.
    assert.deepEqual(body.toolConfig, {
        tools: [
            {
                toolSpec: {
                    name: "tool",
                    inputSchema: { json: { type: "object" } }
                }
            }
        ]
    });
    assert.equal(body.inferenceConfig, undefined);
});

test("synthesizes toolSpecs for tools used in history when the request has none", () => {
    const rendered = bedrockConverseUpstream.renderRequest(
        baseIr({
            messages: [
                { role: "user", content: [{ type: "text", text: "go" }] },
                {
                    role: "assistant",
                    content: [
                        {
                            type: "tool_use",
                            id: "a",
                            name: "search",
                            input: {}
                        },
                        { type: "tool_use", id: "b", name: "fetch", input: {} }
                    ]
                },
                {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            toolUseId: "a",
                            content: [{ type: "text", text: "r" }]
                        },
                        {
                            type: "tool_result",
                            toolUseId: "b",
                            content: [{ type: "text", text: "r" }]
                        }
                    ]
                }
            ],
            toolChoice: { type: "none" }
        }),
        claudeCtx
    );
    const body = rendered.body as Record<string, any>;
    assert.deepEqual(body.toolConfig, {
        tools: ["search", "fetch"].map((name) => ({
            toolSpec: { name, inputSchema: { json: { type: "object" } } }
        }))
    });
});

test("tool choice none sends tools without a choice only when history needs them", () => {
    const tools = [{ name: "f", inputSchema: { type: "object" } }];
    const noHistory = bedrockConverseUpstream.renderRequest(
        baseIr({
            messages: [
                { role: "user", content: [{ type: "text", text: "x" }] }
            ],
            tools,
            toolChoice: { type: "none" }
        }),
        novaCtx
    );
    assert.equal((noHistory.body as any).toolConfig, undefined);

    const withHistory = bedrockConverseUpstream.renderRequest(
        baseIr({
            messages: [
                { role: "user", content: [{ type: "text", text: "x" }] },
                {
                    role: "assistant",
                    content: [
                        { type: "tool_use", id: "1", name: "f", input: {} }
                    ]
                },
                {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            toolUseId: "1",
                            content: [{ type: "text", text: "ok" }]
                        }
                    ]
                }
            ],
            tools,
            toolChoice: { type: "none" }
        }),
        novaCtx
    );
    assert.deepEqual((withHistory.body as any).toolConfig, {
        tools: [
            {
                toolSpec: {
                    name: "f",
                    inputSchema: { json: tools[0].inputSchema }
                }
            }
        ]
    });
});

test("reasoning renders Claude thinking and is dropped for other models", () => {
    const ir = baseIr({
        messages: [{ role: "user", content: [{ type: "text", text: "x" }] }],
        reasoning: { enabled: true, effort: "high" },
        temperature: 0.3,
        topK: 5,
        seed: 1,
        responseFormat: { type: "json_object" }
    });
    const claude = bedrockConverseUpstream.renderRequest(ir, claudeCtx);
    const body = claude.body as Record<string, any>;
    assert.deepEqual(body.additionalModelRequestFields, {
        thinking: { type: "enabled", budget_tokens: 24576 }
    });
    assert.equal(body.inferenceConfig.maxTokens, 24576 + 4096);
    assert.equal(body.inferenceConfig.temperature, undefined);
    assert.deepEqual(claude.dropped, ["seed", "response_format"]);

    const nova = bedrockConverseUpstream.renderRequest(ir, novaCtx);
    const novaBody = nova.body as Record<string, any>;
    assert.equal(novaBody.additionalModelRequestFields, undefined);
    assert.deepEqual(novaBody.inferenceConfig, { temperature: 0.3 });
    assert.deepEqual(nova.dropped, [
        "reasoning",
        "top_k",
        "seed",
        "response_format"
    ]);
});

test("streaming requests use the converse-stream path", () => {
    const rendered = bedrockConverseUpstream.renderRequest(
        baseIr({
            stream: true,
            messages: [{ role: "user", content: [{ type: "text", text: "x" }] }]
        }),
        claudeCtx
    );
    assert.equal(
        rendered.path,
        "/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse-stream"
    );
});

const converseResponse = {
    output: {
        message: {
            role: "assistant",
            content: [
                {
                    reasoningContent: {
                        reasoningText: { text: "hmm", signature: "s" }
                    }
                },
                { text: "Calling." },
                {
                    toolUse: {
                        toolUseId: "tooluse_x",
                        name: "f",
                        input: { q: 1 }
                    }
                }
            ]
        }
    },
    stopReason: "tool_use",
    usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 1015,
        cacheReadInputTokens: 1000,
        cacheWriteInputTokens: 0
    },
    metrics: { latencyMs: 0 }
};

test("parses a Converse response", () => {
    const ir = bedrockConverseUpstream.parseResponse(converseResponse);
    assert.match(ir.id, /^msg_/);
    assert.equal(ir.stopReason, "tool_use");
    assert.deepEqual(ir.content, [
        { type: "thinking", text: "hmm", signature: "s" },
        { type: "text", text: "Calling." },
        { type: "tool_use", id: "tooluse_x", name: "f", input: { q: 1 } }
    ]);
    assert.deepEqual(ir.usage, {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 1000,
        cacheWriteTokens: 0,
        reasoningTokens: 0
    });
    assert.equal(
        bedrockConverseUpstream.parseResponse({
            ...converseResponse,
            stopReason: "guardrail_intervened"
        }).stopReason,
        "content_filter"
    );
});

test("parse -> render round-trips a Converse response", () => {
    const ir = bedrockConverseUpstream.parseResponse(converseResponse);
    const rendered = bedrockConverseClient.renderResponse(ir, {
        requestedModel: "m",
        includeUsage: false,
        clientPath: "/model/m/converse"
    });
    assert.deepEqual(rendered, converseResponse);
});

// --- Streaming

function streamFixture(): Buffer {
    return Buffer.concat([
        encodeEventStreamEvent("messageStart", { role: "assistant" }),
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { reasoningContent: { text: "Think" } }
        }),
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { reasoningContent: { signature: "sig" } }
        }),
        encodeEventStreamEvent("contentBlockStop", { contentBlockIndex: 0 }),
        // Wrapped form.
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockDelta: {
                contentBlockIndex: 1,
                delta: { text: "Héllo " }
            }
        }),
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockIndex: 1,
            delta: { text: "world" }
        }),
        encodeEventStreamEvent("contentBlockStop", { contentBlockIndex: 1 }),
        encodeEventStreamEvent("contentBlockStart", {
            contentBlockIndex: 2,
            start: { toolUse: { toolUseId: "tooluse_9", name: "f" } }
        }),
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockIndex: 2,
            delta: { toolUse: { input: '{"a":' } }
        }),
        encodeEventStreamEvent("contentBlockDelta", {
            contentBlockIndex: 2,
            delta: { toolUse: { input: "1}" } }
        }),
        encodeEventStreamEvent("contentBlockStop", { contentBlockIndex: 2 }),
        encodeEventStreamEvent("messageStop", { stopReason: "tool_use" }),
        encodeEventStreamEvent("metadata", {
            usage: {
                inputTokens: 3,
                outputTokens: 7,
                totalTokens: 10,
                cacheReadInputTokens: 0,
                cacheWriteInputTokens: 0
            },
            metrics: { latencyMs: 12 }
        })
    ]);
}

const expectedStreamEvents: IrStreamEvent[] = [
    { type: "start" },
    { type: "block_start", index: 0, block: { type: "thinking" } },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "Think" }
    },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "signature", signature: "sig" }
    },
    { type: "block_stop", index: 0 },
    { type: "block_start", index: 1, block: { type: "text" } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "Héllo " } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "world" } },
    { type: "block_stop", index: 1 },
    {
        type: "block_start",
        index: 2,
        block: { type: "tool_use", id: "tooluse_9", name: "f" }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: '{"a":' }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: "1}" }
    },
    { type: "block_stop", index: 2 },
    { type: "finish", stopReason: "tool_use", stopSequence: null },
    {
        type: "usage",
        usage: {
            inputTokens: 3,
            outputTokens: 7,
            cacheReadTokens: 0,
            cacheWriteTokens: 0
        }
    },
    { type: "end" }
];

function decodeInChunks(bytes: Buffer, size: number): IrStreamEvent[] {
    const decoder = bedrockConverseUpstream.createStreamDecoder();
    const events: IrStreamEvent[] = [];
    for (let i = 0; i < bytes.length; i += size) {
        events.push(...decoder.push(bytes.subarray(i, i + size)));
    }
    events.push(...decoder.end());
    return events;
}

test("decodes a converse-stream regardless of chunking", () => {
    const bytes = streamFixture();
    for (const size of [1, 7, bytes.length]) {
        assert.deepEqual(
            decodeInChunks(bytes, size),
            expectedStreamEvents,
            `chunk size ${size}`
        );
    }
});

test("decoder emits end at stream end when metadata is missing", () => {
    const bytes = Buffer.concat([
        encodeEventStreamEvent("messageStart", { role: "assistant" }),
        encodeEventStreamEvent("messageStop", { stopReason: "end_turn" })
    ]);
    assert.deepEqual(decodeInChunks(bytes, bytes.length), [
        { type: "start" },
        { type: "finish", stopReason: "end_turn", stopSequence: null },
        { type: "end" }
    ]);
});

test("decoder turns exception messages into errors", () => {
    const bytes = encodeEventStreamMessage(
        {
            ":message-type": "exception",
            ":exception-type": "throttlingException",
            ":content-type": "application/json"
        },
        JSON.stringify({ message: "Too many requests" })
    );
    assert.deepEqual(decodeInChunks(bytes, 5), [
        { type: "error", message: "Too many requests" }
    ]);
});

function decodeEventStream(chunks: Array<string | Uint8Array>) {
    const decoder = new EventStreamDecoder();
    const out: Array<{ headers: Record<string, unknown>; body: unknown }> = [];
    for (const chunk of chunks) {
        if (typeof chunk === "string") {
            assert.equal(chunk, "");
            continue;
        }
        for (const message of decoder.push(chunk)) {
            out.push({
                headers: message.headers,
                body: JSON.parse(Buffer.from(message.payload).toString("utf8"))
            });
        }
    }
    return out;
}

test("encoder output decodes back into Converse stream events", () => {
    const encoder = bedrockConverseClient.createStreamEncoder({
        requestedModel: "m",
        includeUsage: false,
        clientPath: "/model/m/converse-stream"
    });
    assert.equal(encoder.contentType, "application/vnd.amazon.eventstream");
    const normalized: IrStreamEvent[] = [
        { type: "start" },
        { type: "block_start", index: 0, block: { type: "text" } },
        { type: "block_delta", index: 0, delta: { type: "text", text: "Hi" } },
        { type: "block_stop", index: 0 },
        {
            type: "block_start",
            index: 1,
            block: { type: "tool_use", id: "call_1", name: "f" }
        },
        {
            type: "block_delta",
            index: 1,
            delta: { type: "tool_input", partialJson: '{"a":1}' }
        },
        { type: "block_stop", index: 1 },
        {
            type: "finish",
            stopReason: "tool_use",
            usage: { ...emptyIrUsage(), inputTokens: 4, outputTokens: 6 }
        },
        { type: "end" }
    ];
    const messages = decodeEventStream(
        normalized.map((e) => encoder.encode(e))
    );
    assert.deepEqual(
        messages.map((m) => [m.headers[":event-type"], m.body]),
        [
            ["messageStart", { role: "assistant" }],
            [
                "contentBlockDelta",
                { contentBlockIndex: 0, delta: { text: "Hi" } }
            ],
            ["contentBlockStop", { contentBlockIndex: 0 }],
            [
                "contentBlockStart",
                {
                    contentBlockIndex: 1,
                    start: { toolUse: { toolUseId: "call_1", name: "f" } }
                }
            ],
            [
                "contentBlockDelta",
                {
                    contentBlockIndex: 1,
                    delta: { toolUse: { input: '{"a":1}' } }
                }
            ],
            ["contentBlockStop", { contentBlockIndex: 1 }],
            ["messageStop", { stopReason: "tool_use" }],
            [
                "metadata",
                {
                    usage: {
                        inputTokens: 4,
                        outputTokens: 6,
                        totalTokens: 10,
                        cacheReadInputTokens: 0,
                        cacheWriteInputTokens: 0
                    },
                    metrics: { latencyMs: 0 }
                }
            ]
        ]
    );
    for (const m of messages) {
        assert.equal(m.headers[":message-type"], "event");
    }
});

test("encoder output round-trips through the stream decoder", () => {
    const encoder = bedrockConverseClient.createStreamEncoder({
        requestedModel: "m",
        includeUsage: false,
        clientPath: "/model/m/converse-stream"
    });
    const chunks = [
        { type: "start" },
        { type: "block_start", index: 0, block: { type: "text" } },
        { type: "block_delta", index: 0, delta: { type: "text", text: "ok" } },
        { type: "block_stop", index: 0 },
        {
            type: "finish",
            stopReason: "end_turn",
            usage: { ...emptyIrUsage(), inputTokens: 1, outputTokens: 2 }
        },
        { type: "end" }
    ].map((e) => encoder.encode(e as IrStreamEvent));
    const bytes = Buffer.concat(
        chunks.map((c) => (typeof c === "string" ? Buffer.from(c) : c))
    );
    const events = decodeInChunks(bytes, 3);
    assert.deepEqual(events.slice(0, 5), [
        { type: "start" },
        { type: "block_start", index: 0, block: { type: "text" } },
        { type: "block_delta", index: 0, delta: { type: "text", text: "ok" } },
        { type: "block_stop", index: 0 },
        { type: "finish", stopReason: "end_turn", stopSequence: null }
    ]);
    assert.deepEqual(events.at(-1), { type: "end" });
});

test("encoder renders errors as exception messages", () => {
    const encoder = bedrockConverseClient.createStreamEncoder({
        requestedModel: "m",
        includeUsage: false,
        clientPath: "/model/m/converse-stream"
    });
    const bytes = encoder.encode({ type: "error", message: "boom" });
    assert.ok(typeof bytes !== "string");
    const [message] = new EventStreamDecoder().push(bytes);
    assert.equal(message.headers[":message-type"], "exception");
    assert.equal(message.headers[":exception-type"], "internalServerException");
    assert.deepEqual(
        JSON.parse(Buffer.from(message.payload).toString("utf8")),
        { message: "boom" }
    );
});

// --- Cross-format

test("an OpenAI Chat request renders as a Converse request", () => {
    const ir = openAiChatClient.parseRequest({
        body: {
            model: "gpt-4o",
            messages: [
                { role: "system", content: "Be brief." },
                {
                    role: "user",
                    content: [
                        { type: "text", text: "What is this?" },
                        {
                            type: "image_url",
                            image_url: { url: `data:image/jpeg;base64,${PNG}` }
                        }
                    ]
                },
                {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                        {
                            id: "call_abc",
                            type: "function",
                            function: {
                                name: "lookup",
                                arguments: '{"q":"cat"}'
                            }
                        }
                    ]
                },
                { role: "tool", tool_call_id: "call_abc", content: "A cat." },
                { role: "user", content: "Thanks" }
            ],
            tools: [
                {
                    type: "function",
                    function: {
                        name: "lookup",
                        parameters: { type: "object", properties: {} }
                    }
                }
            ],
            tool_choice: "required",
            max_tokens: 100,
            stream: true
        },
        params: {},
        path: "/v1/chat/completions"
    });
    const rendered = bedrockConverseUpstream.renderRequest(ir, claudeCtx);
    assert.equal(
        rendered.path,
        "/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse-stream"
    );
    assert.deepEqual(rendered.dropped, []);
    assert.deepEqual(rendered.body, {
        system: [{ text: "Be brief." }],
        messages: [
            {
                role: "user",
                content: [
                    { text: "What is this?" },
                    { image: { format: "jpeg", source: { bytes: PNG } } }
                ]
            },
            {
                role: "assistant",
                content: [
                    {
                        toolUse: {
                            toolUseId: "call_abc",
                            name: "lookup",
                            input: { q: "cat" }
                        }
                    }
                ]
            },
            {
                role: "user",
                content: [
                    {
                        toolResult: {
                            toolUseId: "call_abc",
                            content: [{ text: "A cat." }]
                        }
                    },
                    { text: "Thanks" }
                ]
            }
        ],
        inferenceConfig: { maxTokens: 100 },
        toolConfig: {
            tools: [
                {
                    toolSpec: {
                        name: "lookup",
                        inputSchema: {
                            json: { type: "object", properties: {} }
                        }
                    }
                }
            ],
            toolChoice: { any: {} }
        }
    });
});

test("a Converse response renders for a Converse client from another provider's IR", () => {
    const ir: IrResponse = {
        id: "chatcmpl-1",
        model: "gpt-4o",
        content: [
            { type: "thinking", text: "unsigned" },
            { type: "text", text: "Done" }
        ],
        stopReason: "content_filter",
        usage: { ...emptyIrUsage(), inputTokens: 2, outputTokens: 3 }
    };
    assert.deepEqual(
        bedrockConverseClient.renderResponse(ir, {
            requestedModel: "m",
            includeUsage: false,
            clientPath: "/model/m/converse"
        }),
        {
            output: {
                message: {
                    role: "assistant",
                    content: [
                        {
                            reasoningContent: {
                                reasoningText: { text: "unsigned" }
                            }
                        },
                        { text: "Done" }
                    ]
                }
            },
            stopReason: "content_filtered",
            usage: {
                inputTokens: 2,
                outputTokens: 3,
                totalTokens: 5,
                cacheReadInputTokens: 0,
                cacheWriteInputTokens: 0
            },
            metrics: { latencyMs: 0 }
        }
    );
});

test("maxTokens is sent only when the client set it or thinking needs it", () => {
    const messages = [
        {
            role: "user" as const,
            content: [{ type: "text" as const, text: "x" }]
        }
    ];
    const plain = bedrockConverseUpstream.renderRequest(baseIr({ messages }), {
        ...claudeCtx,
        defaultMaxTokens: 64000
    }).body as Record<string, any>;
    assert.equal(plain.inferenceConfig?.maxTokens, undefined);

    const thinking = bedrockConverseUpstream.renderRequest(
        baseIr({ messages, reasoning: { enabled: true, budgetTokens: 2048 } }),
        { ...claudeCtx, defaultMaxTokens: 64000 }
    ).body as Record<string, any>;
    assert.equal(thinking.inferenceConfig.maxTokens, 64000);
    assert.deepEqual(thinking.additionalModelRequestFields.thinking, {
        type: "enabled",
        budget_tokens: 2048
    });
});

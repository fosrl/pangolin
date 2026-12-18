import { test } from "node:test";
import assert from "node:assert/strict";
import type { IrRequest, IrStreamEvent } from "@server/lib/aiTranslation/ir";
import { TranslationError } from "@server/lib/aiTranslation/types";
import { anthropicClient } from "@server/lib/aiTranslation/protocols/anthropicMessages";
import {
    decodeToolId,
    encodeToolId,
    geminiClient,
    geminiUpstream,
    sanitizeOpenApiSchema,
    vertexGeminiUpstream
} from "@server/lib/aiTranslation/protocols/gemini";

const ctx = (model = "gemini-2.5-flash") => ({
    upstreamModel: model,
    providerType: "google",
    defaultMaxTokens: 4096
});

const parse = (body: unknown, stream = false, model = "gemini-2.5-flash") =>
    geminiClient.parseRequest({
        body,
        params: { model },
        path: `/v1beta/models/${model}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`
    });

const render = (ir: IrRequest, model = "gemini-2.5-flash") =>
    geminiUpstream.renderRequest(ir, ctx(model));

test("parses model, stream flag, system instruction and generation config", () => {
    const ir = geminiClient.parseRequest({
        body: {
            systemInstruction: { parts: [{ text: "be brief" }] },
            contents: [{ role: "user", parts: [{ text: "hi" }] }],
            generationConfig: {
                maxOutputTokens: 100,
                temperature: 0.5,
                topP: 0.9,
                topK: 40,
                stopSequences: ["END"],
                seed: 7,
                presencePenalty: 0.1,
                frequencyPenalty: 0.2,
                candidateCount: 2
            },
            safetySettings: [{ category: "x", threshold: "y" }],
            cachedContent: "cachedContents/abc"
        },
        params: { model: "models/gemini-2.5-pro" },
        path: "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse"
    });
    assert.equal(ir.model, "gemini-2.5-pro");
    assert.equal(ir.stream, true);
    assert.deepEqual(ir.system, [{ type: "text", text: "be brief" }]);
    assert.deepEqual(ir.messages, [
        { role: "user", content: [{ type: "text", text: "hi" }] }
    ]);
    assert.equal(ir.maxTokens, 100);
    assert.equal(ir.temperature, 0.5);
    assert.equal(ir.topP, 0.9);
    assert.equal(ir.topK, 40);
    assert.deepEqual(ir.stop, ["END"]);
    assert.equal(ir.seed, 7);
    assert.equal(ir.presencePenalty, 0.1);
    assert.equal(ir.frequencyPenalty, 0.2);
    assert.deepEqual(ir.ignoredParams.sort(), [
        "cachedContent",
        "generationConfig.candidateCount"
    ]);
});

test("function calling history with ids round-trips", () => {
    const body = {
        contents: [
            { role: "user", parts: [{ text: "weather?" }] },
            {
                role: "model",
                parts: [
                    {
                        functionCall: {
                            id: "gi_a1",
                            name: "get_weather",
                            args: { city: "Paris" }
                        }
                    }
                ]
            },
            {
                role: "user",
                parts: [
                    {
                        functionResponse: {
                            id: "gi_a1",
                            name: "get_weather",
                            response: { temp: 20 }
                        }
                    }
                ]
            }
        ],
        tools: [
            {
                functionDeclarations: [
                    {
                        name: "get_weather",
                        description: "Weather",
                        parameters: {
                            type: "OBJECT",
                            properties: {
                                city: { type: "STRING", nullable: true }
                            },
                            required: ["city"]
                        }
                    }
                ]
            },
            { googleSearch: {} }
        ],
        toolConfig: {
            functionCallingConfig: {
                mode: "ANY",
                allowedFunctionNames: ["get_weather"]
            }
        }
    };
    const ir = parse(body);
    assert.deepEqual(ir.tools, [
        {
            name: "get_weather",
            description: "Weather",
            inputSchema: {
                type: "object",
                properties: { city: { type: ["string", "null"] } },
                required: ["city"]
            }
        }
    ]);
    assert.deepEqual(ir.toolChoice, { type: "tool", name: "get_weather" });
    assert.deepEqual(ir.ignoredParams, ["tools.googleSearch"]);
    assert.deepEqual(ir.messages[1].content[0], {
        type: "tool_use",
        id: "gi_a1",
        name: "get_weather",
        input: { city: "Paris" }
    });
    assert.deepEqual(ir.messages[2].content[0], {
        type: "tool_result",
        toolUseId: "gi_a1",
        name: "get_weather",
        content: [{ type: "text", text: '{"temp":20}' }]
    });

    const out = render(ir).body as any;
    assert.deepEqual(out.contents[1], {
        role: "model",
        parts: [
            {
                functionCall: {
                    id: "a1",
                    name: "get_weather",
                    args: { city: "Paris" }
                }
            }
        ]
    });
    assert.deepEqual(out.contents[2], {
        role: "user",
        parts: [
            {
                functionResponse: {
                    id: "a1",
                    name: "get_weather",
                    response: { temp: 20 }
                }
            }
        ]
    });
    assert.deepEqual(
        out.tools[0].functionDeclarations[0].parametersJsonSchema,
        {
            type: "object",
            properties: { city: { type: ["string", "null"] } },
            required: ["city"]
        }
    );
    assert.deepEqual(out.toolConfig, {
        functionCallingConfig: {
            mode: "ANY",
            allowedFunctionNames: ["get_weather"]
        }
    });
});

test("function responses without ids match calls by name order", () => {
    const ir = parse({
        contents: [
            { role: "user", parts: [{ text: "go" }] },
            {
                role: "model",
                parts: [
                    { functionCall: { name: "a", args: {} } },
                    { functionCall: { name: "b", args: {} } },
                    { functionCall: { name: "a", args: { n: 2 } } }
                ]
            },
            {
                role: "user",
                parts: [
                    { functionResponse: { name: "b", response: { r: "b" } } },
                    { functionResponse: { name: "a", response: { r: "a1" } } },
                    {
                        functionResponse: {
                            name: "a",
                            response: { content: "plain" }
                        }
                    }
                ]
            }
        ]
    });
    const calls = ir.messages[1].content as any[];
    const results = ir.messages[2].content as any[];
    assert.equal(new Set(calls.map((c) => c.id)).size, 3);
    assert.equal(results[0].toolUseId, calls[1].id);
    assert.equal(results[1].toolUseId, calls[0].id);
    assert.equal(results[2].toolUseId, calls[2].id);
    assert.deepEqual(results[2].content, [{ type: "text", text: "plain" }]);

    // Rendered back without ids (not Gemini-issued), plain text re-wrapped.
    const out = render(ir).body as any;
    assert.deepEqual(out.contents[1].parts[0], {
        functionCall: { name: "a", args: {} }
    });
    assert.deepEqual(out.contents[2].parts[2], {
        functionResponse: { name: "a", response: { content: "plain" } }
    });
});

test("images, documents and file uris parse and render", () => {
    const ir = parse({
        contents: [
            {
                role: "user",
                parts: [
                    { inlineData: { mimeType: "image/png", data: "AAA" } },
                    {
                        inlineData: { mimeType: "application/pdf", data: "BBB" }
                    },
                    {
                        fileData: {
                            mimeType: "image/jpeg",
                            fileUri: "gs://b/cat.jpg"
                        }
                    },
                    { text: "describe" }
                ]
            }
        ]
    });
    assert.deepEqual(ir.messages[0].content, [
        {
            type: "image",
            source: { kind: "base64", mediaType: "image/png", data: "AAA" }
        },
        {
            type: "document",
            source: {
                kind: "base64",
                mediaType: "application/pdf",
                data: "BBB"
            },
            filename: undefined
        },
        { type: "image", source: { kind: "url", url: "gs://b/cat.jpg" } },
        { type: "text", text: "describe" }
    ]);
    const out = render(ir).body as any;
    assert.deepEqual(out.contents[0].parts, [
        { inlineData: { mimeType: "image/png", data: "AAA" } },
        { inlineData: { mimeType: "application/pdf", data: "BBB" } },
        { fileData: { mimeType: "image/jpeg", fileUri: "gs://b/cat.jpg" } },
        { text: "describe" }
    ]);
});

test("json schema response format round-trips; legacy models get a sanitized schema", () => {
    const schema = {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        additionalProperties: false,
        properties: {
            item: { $ref: "#/$defs/Item" },
            note: { type: ["string", "null"] }
        },
        $defs: {
            Item: {
                type: "object",
                properties: { n: { type: "integer", exclusiveMinimum: 0 } }
            }
        }
    };
    const ir = parse({
        contents: [{ role: "user", parts: [{ text: "x" }] }],
        generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: schema
        }
    });
    assert.deepEqual(ir.responseFormat, {
        type: "json_schema",
        name: "response",
        schema
    });
    const gen = (render(ir).body as any).generationConfig;
    assert.equal(gen.responseMimeType, "application/json");
    const { $schema: _s, ...withoutDialect } = schema;
    assert.deepEqual(gen.responseJsonSchema, withoutDialect);

    const legacy = (render(ir, "gemini-2.0-flash").body as any)
        .generationConfig;
    assert.equal(legacy.responseJsonSchema, undefined);
    assert.deepEqual(legacy.responseSchema, {
        type: "object",
        properties: {
            item: {
                type: "object",
                properties: { n: { type: "integer" } }
            },
            note: { type: "string", nullable: true }
        }
    });

    const jsonMode = parse({
        contents: [{ role: "user", parts: [{ text: "x" }] }],
        generationConfig: { responseMimeType: "application/json" }
    });
    assert.deepEqual(jsonMode.responseFormat, { type: "json_object" });
});

test("sanitizeOpenApiSchema handles anyOf with null and const", () => {
    assert.deepEqual(
        sanitizeOpenApiSchema({
            anyOf: [{ type: "string" }, { type: "null" }]
        }),
        { nullable: true, type: "string" }
    );
    assert.deepEqual(sanitizeOpenApiSchema({ const: "a" }), {
        enum: ["a"],
        type: "string"
    });
});

test("thinking config parses and renders per model generation", () => {
    const withThinking = (thinkingConfig: unknown) =>
        parse({
            contents: [{ role: "user", parts: [{ text: "x" }] }],
            generationConfig: { thinkingConfig }
        }).reasoning;
    assert.deepEqual(withThinking({ thinkingBudget: 0 }), { enabled: false });
    assert.deepEqual(withThinking({ thinkingBudget: -1 }), { enabled: true });
    assert.deepEqual(
        withThinking({ thinkingBudget: 2048, includeThoughts: true }),
        { enabled: true, budgetTokens: 2048 }
    );
    assert.deepEqual(withThinking({ thinkingLevel: "LOW" }), {
        enabled: true,
        effort: "low"
    });

    const base = parse({
        contents: [{ role: "user", parts: [{ text: "x" }] }]
    });
    const thinkingOf = (reasoning: IrRequest["reasoning"], model: string) =>
        (render({ ...base, reasoning }, model).body as any).generationConfig
            ?.thinkingConfig;
    assert.deepEqual(
        thinkingOf({ enabled: true, budgetTokens: 3000 }, "gemini-2.5-flash"),
        { includeThoughts: true, thinkingBudget: 3000 }
    );
    assert.deepEqual(thinkingOf({ enabled: true }, "gemini-2.5-flash"), {
        includeThoughts: true,
        thinkingBudget: -1
    });
    assert.deepEqual(thinkingOf({ enabled: false }, "gemini-2.5-flash"), {
        thinkingBudget: 0
    });
    assert.equal(thinkingOf({ enabled: false }, "gemini-2.5-pro"), undefined);
    assert.deepEqual(
        thinkingOf({ enabled: true, effort: "medium" }, "gemini-3-pro-preview"),
        { includeThoughts: true, thinkingLevel: "high" }
    );
});

test("thoughtSignature on a function call survives parse -> IR -> render", () => {
    const ir = parse({
        contents: [
            { role: "user", parts: [{ text: "go" }] },
            {
                role: "model",
                parts: [
                    {
                        text: "plan",
                        thought: true,
                        thoughtSignature: "c2lnLXRob3VnaHQ="
                    },
                    {
                        functionCall: { id: "gi_x", name: "f", args: {} },
                        thoughtSignature: "c2lnLWNhbGw+/w=="
                    }
                ]
            },
            {
                role: "user",
                parts: [{ functionResponse: { name: "f", response: {} } }]
            }
        ]
    });
    const call = ir.messages[1].content[1] as any;
    assert.match(call.id, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeToolId(call.id), {
        base: "gi_x",
        signature: "c2lnLWNhbGw+/w=="
    });
    assert.equal((ir.messages[2].content[0] as any).toolUseId, call.id);

    const out = render(ir, "gemini-3-pro-preview").body as any;
    assert.deepEqual(out.contents[1].parts, [
        { text: "plan", thought: true, thoughtSignature: "c2lnLXRob3VnaHQ=" },
        {
            functionCall: { id: "x", name: "f", args: {} },
            thoughtSignature: "c2lnLWNhbGw+/w=="
        }
    ]);
    assert.deepEqual(out.contents[2].parts[0].functionResponse, {
        id: "x",
        name: "f",
        response: {}
    });
});

test("gemini 3 gets the validator-skip signature when history has none", () => {
    const ir = parse({
        contents: [
            { role: "user", parts: [{ text: "go" }] },
            {
                role: "model",
                parts: [
                    { functionCall: { name: "f", args: {} } },
                    { functionCall: { name: "g", args: {} } }
                ]
            }
        ]
    });
    const parts = (render(ir, "gemini-3-flash").body as any).contents[1].parts;
    assert.equal(parts[0].thoughtSignature, "skip_thought_signature_validator");
    assert.equal(parts[1].thoughtSignature, undefined);
    const old = (render(ir, "gemini-2.5-flash").body as any).contents[1].parts;
    assert.equal(old[0].thoughtSignature, undefined);
});

test("encodeToolId is reversible and id-safe", () => {
    const id = encodeToolId("call_1", "a+b/c==__ts__");
    assert.match(id, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeToolId(id), {
        base: "call_1",
        signature: "a+b/c==__ts__"
    });
    assert.deepEqual(decodeToolId("call_1"), { base: "call_1" });
});

const RESPONSE = {
    candidates: [
        {
            content: {
                role: "model",
                parts: [
                    { text: "thinking...", thought: true },
                    { text: "Hello " },
                    { text: "world" },
                    {
                        functionCall: { name: "f", args: { a: 1 } },
                        thoughtSignature: "U0lH"
                    }
                ]
            },
            finishReason: "STOP",
            index: 0
        }
    ],
    usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 30,
        toolUsePromptTokenCount: 5,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 10,
        totalTokenCount: 135
    },
    modelVersion: "gemini-2.5-flash-001",
    responseId: "resp-1"
};

test("parses a response with usage math", () => {
    const ir = geminiUpstream.parseResponse(RESPONSE);
    assert.equal(ir.id, "resp-1");
    assert.equal(ir.model, "gemini-2.5-flash-001");
    assert.equal(ir.stopReason, "tool_use");
    assert.deepEqual(ir.content.slice(0, 2), [
        { type: "thinking", text: "thinking..." },
        { type: "text", text: "Hello world" }
    ]);
    const call = ir.content[2] as any;
    assert.equal(call.name, "f");
    assert.deepEqual(call.input, { a: 1 });
    assert.equal(decodeToolId(call.id).signature, "U0lH");
    assert.deepEqual(ir.usage, {
        inputTokens: 75,
        outputTokens: 30,
        cacheReadTokens: 30,
        cacheWriteTokens: 0,
        reasoningTokens: 10
    });
});

test("maps finish reasons and prompt blocks", () => {
    const withReason = (finishReason: string) =>
        geminiUpstream.parseResponse({
            candidates: [{ content: { parts: [{ text: "x" }] }, finishReason }]
        }).stopReason;
    assert.equal(withReason("MAX_TOKENS"), "max_tokens");
    assert.equal(withReason("SAFETY"), "content_filter");
    assert.equal(withReason("RECITATION"), "content_filter");
    assert.equal(withReason("MALFORMED_FUNCTION_CALL"), "end_turn");
    const blocked = geminiUpstream.parseResponse({
        promptFeedback: { blockReason: "SAFETY" }
    });
    assert.equal(blocked.stopReason, "content_filter");
    assert.deepEqual(blocked.content, []);
});

test("renders a response for a Gemini client", () => {
    const ir = geminiUpstream.parseResponse(RESPONSE);
    const out = geminiClient.renderResponse(ir, {
        requestedModel: "my-alias",
        includeUsage: false,
        clientPath: "/v1beta/models/my-alias:generateContent"
    }) as any;
    assert.equal(out.modelVersion, "my-alias");
    assert.equal(out.responseId, "resp-1");
    assert.equal(out.candidates[0].finishReason, "STOP");
    const parts = out.candidates[0].content.parts;
    assert.deepEqual(parts[0], { text: "thinking...", thought: true });
    assert.deepEqual(parts[1], { text: "Hello world" });
    assert.equal(parts[2].thoughtSignature, "U0lH");
    assert.equal(parts[2].functionCall.name, "f");
    assert.match(parts[2].functionCall.id, /^call_/);
    assert.deepEqual(out.usageMetadata, {
        promptTokenCount: 105,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 10,
        totalTokenCount: 135,
        cachedContentTokenCount: 30
    });
});

const SSE_FIXTURE =
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Let me think","thought":true}]}}],"modelVersion":"gemini-2.5-flash","responseId":"r1"}\r\n\r\n' +
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hi "}]}}],"usageMetadata":{"promptTokenCount":10}}\r\n\r\n' +
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"thére"}]}}]}\r\n\r\n' +
    'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"id":"c9","name":"f","args":{"q":"é"}},"thoughtSignature":"U0lH"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"thoughtsTokenCount":3}}\r\n\r\n';

function decodeIn(body: string, size: number): IrStreamEvent[] {
    const bytes = new TextEncoder().encode(body);
    const decoder = geminiUpstream.createStreamDecoder();
    const events: IrStreamEvent[] = [];
    for (let i = 0; i < bytes.length; i += size) {
        events.push(...decoder.push(bytes.slice(i, i + size)));
    }
    events.push(...decoder.end());
    return events;
}

const EXPECTED_EVENTS: IrStreamEvent[] = [
    { type: "start", id: "r1", model: "gemini-2.5-flash" },
    { type: "block_start", index: 0, block: { type: "thinking" } },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "Let me think" }
    },
    { type: "block_stop", index: 0 },
    { type: "block_start", index: 1, block: { type: "text" } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "Hi " } },
    {
        type: "usage",
        usage: {
            inputTokens: 10,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0
        }
    },
    { type: "block_delta", index: 1, delta: { type: "text", text: "thére" } },
    { type: "block_stop", index: 1 },
    {
        type: "block_start",
        index: 2,
        block: {
            type: "tool_use",
            id: encodeToolId("gi_c9", "U0lH"),
            name: "f"
        }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: '{"q":"é"}' }
    },
    { type: "block_stop", index: 2 },
    { type: "finish", stopReason: "tool_use" },
    {
        type: "usage",
        usage: {
            inputTokens: 10,
            outputTokens: 8,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 3
        }
    },
    { type: "end" }
];

test("stream decoder gives identical events for any SSE chunking", () => {
    assert.deepEqual(
        decodeIn(SSE_FIXTURE, SSE_FIXTURE.length * 4),
        EXPECTED_EVENTS
    );
    assert.deepEqual(decodeIn(SSE_FIXTURE, 1), EXPECTED_EVENTS);
    assert.deepEqual(decodeIn(SSE_FIXTURE, 7), EXPECTED_EVENTS);
});

test("stream decoder reads a JSON-array stream", () => {
    const chunks = SSE_FIXTURE.split("\r\n\r\n")
        .filter(Boolean)
        .map((frame) => frame.slice("data: ".length));
    const body = `[${chunks.join(",\r\n")}]`;
    assert.deepEqual(decodeIn(body, 5), EXPECTED_EVENTS);
    assert.deepEqual(decodeIn(body, body.length), EXPECTED_EVENTS);
});

const NORMALIZED: IrStreamEvent[] = [
    { type: "start", id: "r1" },
    { type: "block_start", index: 0, block: { type: "thinking" } },
    { type: "block_delta", index: 0, delta: { type: "thinking", text: "hm" } },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "signature", signature: "gemini:VFM=" }
    },
    { type: "block_stop", index: 0 },
    { type: "block_start", index: 1, block: { type: "text" } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "Hi" } },
    { type: "block_stop", index: 1 },
    {
        type: "block_start",
        index: 2,
        block: {
            type: "tool_use",
            id: encodeToolId("call_1", "U0lH"),
            name: "f"
        }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: '{"a":1}' }
    },
    { type: "block_stop", index: 2 },
    {
        type: "finish",
        stopReason: "tool_use",
        usage: {
            inputTokens: 7,
            outputTokens: 9,
            cacheReadTokens: 2,
            cacheWriteTokens: 0,
            reasoningTokens: 4
        }
    },
    { type: "end" }
];

function encodeAll(clientPath: string): { contentType: string; body: string } {
    const encoder = geminiClient.createStreamEncoder({
        requestedModel: "alias",
        includeUsage: false,
        clientPath
    });
    let body = "";
    for (const e of NORMALIZED) body += encoder.encode(e) as string;
    return { contentType: encoder.contentType, body };
}

function checkEncodedChunks(chunks: any[]) {
    const parts = chunks.flatMap((c) => c.candidates[0].content.parts);
    assert.deepEqual(parts, [
        { text: "hm", thought: true },
        { text: "", thought: true, thoughtSignature: "VFM=" },
        { text: "Hi" },
        {
            functionCall: { id: "call_1", name: "f", args: { a: 1 } },
            thoughtSignature: "U0lH"
        },
        { text: "" }
    ]);
    const last = chunks[chunks.length - 1];
    assert.equal(last.candidates[0].finishReason, "STOP");
    assert.deepEqual(last.usageMetadata, {
        promptTokenCount: 9,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 4,
        totalTokenCount: 18,
        cachedContentTokenCount: 2
    });
    for (const c of chunks) {
        assert.equal(c.modelVersion, "alias");
        assert.equal(c.responseId, "r1");
        assert.equal(c.candidates[0].content.role, "model");
    }
}

test("stream encoder writes SSE when the client asked for alt=sse", () => {
    const { contentType, body } = encodeAll(
        "/v1beta/models/alias:streamGenerateContent?alt=sse"
    );
    assert.equal(contentType, "text/event-stream");
    const chunks = body
        .split("\r\n\r\n")
        .filter(Boolean)
        .map((f) => {
            assert.ok(f.startsWith("data: "));
            return JSON.parse(f.slice("data: ".length));
        });
    checkEncodedChunks(chunks);
    // And our own decoder reads it back.
    const events = decodeIn(body, 3);
    assert.equal(events.filter((e) => e.type === "finish").length, 1);
});

test("stream encoder writes a JSON array otherwise", () => {
    const { contentType, body } = encodeAll(
        "/v1beta/models/alias:streamGenerateContent"
    );
    assert.equal(contentType, "application/json");
    checkEncodedChunks(JSON.parse(body));
});

test("vertex path rendering and missing vertex config", () => {
    const ir = parse(
        { contents: [{ role: "user", parts: [{ text: "x" }] }] },
        true
    );
    const out = vertexGeminiUpstream.renderRequest(ir, {
        ...ctx("gemini-2.5-pro"),
        vertex: { project: "proj", location: "us-central1" }
    });
    assert.equal(
        out.path,
        "/v1/projects/proj/locations/us-central1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse"
    );
    assert.equal(
        geminiUpstream.renderRequest({ ...ir, stream: false }, ctx()).path,
        "/v1beta/models/gemini-2.5-flash:generateContent"
    );
    assert.throws(
        () => vertexGeminiUpstream.renderRequest(ir, ctx()),
        (err: unknown) =>
            err instanceof TranslationError &&
            err.status === 500 &&
            err.kind === "internal"
    );
});

test("Google Vertex client path parses the same way", () => {
    const ir = geminiClient.parseRequest({
        body: { contents: [{ role: "user", parts: [{ text: "x" }] }] },
        params: { model: "gemini-2.5-flash" },
        path: "/v1/projects/p/locations/l/publishers/google/models/gemini-2.5-flash:generateContent"
    });
    assert.equal(ir.model, "gemini-2.5-flash");
    assert.equal(ir.stream, false);
});

test("an Anthropic request renders to Gemini", () => {
    const ir = anthropicClient.parseRequest({
        body: {
            model: "claude-x",
            max_tokens: 512,
            system: "sys",
            thinking: { type: "enabled", budget_tokens: 2000 },
            tools: [
                {
                    name: "lookup",
                    description: "Look up",
                    input_schema: {
                        type: "object",
                        properties: { q: { type: "string" } }
                    }
                }
            ],
            tool_choice: { type: "auto" },
            messages: [
                {
                    role: "user",
                    content: [
                        {
                            type: "image",
                            source: {
                                type: "url",
                                url: "https://x.test/a.png"
                            }
                        },
                        { type: "text", text: "find" }
                    ]
                },
                {
                    role: "assistant",
                    content: [
                        {
                            type: "thinking",
                            thinking: "anthropic thought",
                            signature: "anthropic-sig"
                        },
                        {
                            type: "tool_use",
                            id: "toolu_1",
                            name: "lookup",
                            input: { q: "a" }
                        }
                    ]
                },
                {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: "toolu_1",
                            content: "not json",
                            is_error: true
                        },
                        { type: "text", text: "and?" }
                    ]
                }
            ]
        },
        params: {},
        path: "/v1/messages"
    });
    const out = geminiUpstream.renderRequest(ir, ctx());
    assert.deepEqual(out.body, {
        contents: [
            {
                role: "user",
                parts: [
                    {
                        fileData: {
                            mimeType: "image/png",
                            fileUri: "https://x.test/a.png"
                        }
                    },
                    { text: "find" }
                ]
            },
            {
                role: "model",
                parts: [{ functionCall: { name: "lookup", args: { q: "a" } } }]
            },
            {
                role: "user",
                parts: [
                    {
                        functionResponse: {
                            name: "lookup",
                            response: { error: "not json" }
                        }
                    },
                    { text: "and?" }
                ]
            }
        ],
        systemInstruction: { parts: [{ text: "sys" }] },
        tools: [
            {
                functionDeclarations: [
                    {
                        name: "lookup",
                        description: "Look up",
                        parametersJsonSchema: {
                            type: "object",
                            properties: { q: { type: "string" } }
                        }
                    }
                ]
            }
        ],
        toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        generationConfig: {
            maxOutputTokens: 512,
            thinkingConfig: { includeThoughts: true, thinkingBudget: 2000 }
        }
    });
    assert.deepEqual(out.dropped, []);
});

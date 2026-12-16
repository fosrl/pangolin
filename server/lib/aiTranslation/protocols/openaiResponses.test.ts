import { test } from "node:test";
import assert from "node:assert/strict";
import type { IrStreamEvent } from "@server/lib/aiTranslation/ir";
import { SseParser } from "@server/lib/aiTranslation/sse";
import { TranslationError } from "@server/lib/aiTranslation/types";
import { openAiChatClient } from "@server/lib/aiTranslation/protocols/openaiChat";
import {
    openAiResponsesClient,
    openAiResponsesUpstream
} from "@server/lib/aiTranslation/protocols/openaiResponses";

const renderCtx = {
    upstreamModel: "gpt-5-mini",
    providerType: "openai",
    defaultMaxTokens: 4096
};
const responseCtx = {
    requestedModel: "my-alias",
    includeUsage: false,
    clientPath: "/v1/responses"
};

function parse(body: unknown) {
    return openAiResponsesClient.parseRequest({
        body,
        params: {},
        path: "/v1/responses"
    });
}

const historyRequest = {
    model: "gpt-5-mini",
    instructions: "Be brief.",
    input: [
        { role: "developer", content: "Use metric units." },
        {
            type: "message",
            role: "user",
            content: [
                { type: "input_text", text: "Weather here?" },
                {
                    type: "input_image",
                    image_url: "data:image/png;base64,AAAA",
                    detail: "auto"
                },
                {
                    type: "input_file",
                    filename: "a.pdf",
                    file_data: "data:application/pdf;base64,JVBE"
                }
            ]
        },
        {
            type: "reasoning",
            id: "rs_1",
            summary: [{ type: "summary_text", text: "Need location." }],
            encrypted_content: "gAAAA"
        },
        {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Checking." }]
        },
        {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "get_weather",
            arguments: '{"city":"Paris"}'
        },
        {
            type: "function_call_output",
            call_id: "call_1",
            output: "18C"
        }
    ],
    tools: [
        {
            type: "function",
            name: "get_weather",
            description: "Weather lookup",
            parameters: {
                type: "object",
                properties: { city: { type: "string" } }
            },
            strict: true
        },
        { type: "web_search" }
    ],
    tool_choice: { type: "function", name: "get_weather" },
    parallel_tool_calls: false,
    max_output_tokens: 500,
    temperature: 0.5,
    reasoning: { effort: "low", summary: "auto" },
    text: {
        format: {
            type: "json_schema",
            name: "weather",
            schema: { type: "object" },
            strict: true
        }
    },
    stream: true,
    store: true,
    metadata: { a: "b" },
    include: ["reasoning.encrypted_content"],
    top_logprobs: 2
};

test("parses Responses input items, tools and options into the IR", () => {
    const ir = parse(historyRequest);
    assert.deepEqual(ir.system, [
        { type: "text", text: "Be brief." },
        { type: "text", text: "Use metric units." }
    ]);
    assert.deepEqual(ir.messages, [
        {
            role: "user",
            content: [
                { type: "text", text: "Weather here?" },
                {
                    type: "image",
                    source: {
                        kind: "base64",
                        mediaType: "image/png",
                        data: "AAAA"
                    }
                },
                {
                    type: "document",
                    filename: "a.pdf",
                    source: {
                        kind: "base64",
                        mediaType: "application/pdf",
                        data: "JVBE"
                    }
                }
            ]
        },
        {
            role: "assistant",
            content: [
                { type: "thinking", text: "Need location." },
                { type: "text", text: "Checking." },
                {
                    type: "tool_use",
                    id: "call_1",
                    name: "get_weather",
                    input: { city: "Paris" }
                }
            ]
        },
        {
            role: "user",
            content: [
                {
                    type: "tool_result",
                    toolUseId: "call_1",
                    name: "get_weather",
                    content: [{ type: "text", text: "18C" }]
                }
            ]
        }
    ]);
    assert.equal(ir.tools?.length, 1);
    assert.equal(ir.tools?.[0].name, "get_weather");
    assert.deepEqual(ir.toolChoice, { type: "tool", name: "get_weather" });
    assert.equal(ir.parallelToolCalls, false);
    assert.equal(ir.maxTokens, 500);
    assert.equal(ir.temperature, 0.5);
    assert.deepEqual(ir.reasoning, { enabled: true, effort: "low" });
    assert.deepEqual(ir.responseFormat, {
        type: "json_schema",
        name: "weather",
        description: undefined,
        schema: { type: "object" },
        strict: true
    });
    assert.equal(ir.stream, true);
    assert.deepEqual(ir.ignoredParams.sort(), [
        "tools.web_search",
        "top_logprobs"
    ]);
});

test("a string input becomes a single user message", () => {
    const ir = parse({ model: "m", input: "hi" });
    assert.deepEqual(ir.messages, [
        { role: "user", content: [{ type: "text", text: "hi" }] }
    ]);
    assert.deepEqual(ir.ignoredParams, []);
});

test("previous_response_id and conversation are rejected", () => {
    assert.throws(
        () =>
            parse({ model: "m", input: "hi", previous_response_id: "resp_1" }),
        (err: unknown) =>
            err instanceof TranslationError &&
            err.status === 400 &&
            /previous_response_id/.test(err.message)
    );
    assert.throws(
        () => parse({ model: "m", input: "hi", conversation: "conv_1" }),
        (err: unknown) =>
            err instanceof TranslationError && /conversation/.test(err.message)
    );
});

test("file_id references are noted as ignored", () => {
    const ir = parse({
        model: "m",
        input: [
            {
                role: "user",
                content: [
                    { type: "input_text", text: "x" },
                    { type: "input_image", file_id: "file_1" },
                    { type: "input_file", file_id: "file_2" }
                ]
            },
            { type: "item_reference", id: "msg_1" }
        ]
    });
    assert.deepEqual(ir.ignoredParams, [
        "input.input_image.file_id",
        "input.input_file.file_id",
        "input.item_reference"
    ]);
});

test("renders the IR back into a Responses request", () => {
    const rendered = openAiResponsesUpstream.renderRequest(
        parse(historyRequest),
        renderCtx
    );
    assert.equal(rendered.path, "/v1/responses");
    assert.deepEqual(rendered.dropped, []);
    assert.deepEqual(rendered.body, {
        model: "gpt-5-mini",
        store: false,
        instructions: "Be brief.\n\nUse metric units.",
        input: [
            {
                type: "message",
                role: "user",
                content: [
                    { type: "input_text", text: "Weather here?" },
                    {
                        type: "input_image",
                        image_url: "data:image/png;base64,AAAA",
                        detail: "auto"
                    },
                    {
                        type: "input_file",
                        filename: "a.pdf",
                        file_data: "data:application/pdf;base64,JVBE"
                    }
                ]
            },
            {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "Checking." }]
            },
            {
                type: "function_call",
                call_id: "call_1",
                name: "get_weather",
                arguments: '{"city":"Paris"}'
            },
            {
                type: "function_call_output",
                call_id: "call_1",
                output: "18C"
            }
        ],
        tools: [
            {
                type: "function",
                name: "get_weather",
                description: "Weather lookup",
                parameters: {
                    type: "object",
                    properties: { city: { type: "string" } }
                },
                strict: false
            }
        ],
        tool_choice: { type: "function", name: "get_weather" },
        parallel_tool_calls: false,
        max_output_tokens: 500,
        temperature: 0.5,
        text: {
            format: {
                type: "json_schema",
                name: "weather",
                schema: { type: "object" },
                strict: true
            }
        },
        reasoning: { effort: "low" },
        stream: true
    });
});

test("reasoning is only sent to reasoning-capable models", () => {
    const ir = parse({
        model: "m",
        input: "hi",
        reasoning: { effort: "high" }
    });
    const body = openAiResponsesUpstream.renderRequest(ir, {
        ...renderCtx,
        upstreamModel: "gpt-4.1"
    }).body as Record<string, unknown>;
    assert.equal(body.reasoning, undefined);
});

test("an OpenAI Chat request renders as a Responses request", () => {
    const ir = openAiChatClient.parseRequest({
        body: {
            model: "gpt-4o",
            messages: [
                { role: "system", content: "sys" },
                { role: "user", content: "Add 2 and 3" },
                {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                        {
                            id: "call_9",
                            type: "function",
                            function: {
                                name: "add",
                                arguments: '{"a":2,"b":3}'
                            }
                        }
                    ]
                },
                { role: "tool", tool_call_id: "call_9", content: "5" }
            ],
            tools: [
                {
                    type: "function",
                    function: {
                        name: "add",
                        parameters: { type: "object" }
                    }
                }
            ],
            tool_choice: "required",
            response_format: { type: "json_object" },
            max_completion_tokens: 100,
            stop: ["END"]
        },
        params: {},
        path: "/v1/chat/completions"
    });
    const rendered = openAiResponsesUpstream.renderRequest(ir, {
        ...renderCtx,
        upstreamModel: "gpt-4o"
    });
    assert.deepEqual(rendered.dropped, ["stop"]);
    assert.deepEqual(rendered.body, {
        model: "gpt-4o",
        store: false,
        instructions: "sys",
        input: [
            {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Add 2 and 3" }]
            },
            {
                type: "function_call",
                call_id: "call_9",
                name: "add",
                arguments: '{"a":2,"b":3}'
            },
            { type: "function_call_output", call_id: "call_9", output: "5" }
        ],
        tools: [
            {
                type: "function",
                name: "add",
                parameters: { type: "object" },
                strict: false
            }
        ],
        tool_choice: "required",
        max_output_tokens: 100,
        text: { format: { type: "json_object" } }
    });
});

const providerResponse = {
    id: "resp_abc",
    object: "response",
    created_at: 1700000000,
    status: "completed",
    model: "gpt-5-mini-2025-08-07",
    output: [
        {
            id: "rs_1",
            type: "reasoning",
            summary: [
                { type: "summary_text", text: "First." },
                { type: "summary_text", text: "Second." }
            ]
        },
        {
            id: "msg_1",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
                { type: "output_text", text: "Let me look.", annotations: [] }
            ]
        },
        {
            id: "fc_1",
            type: "function_call",
            status: "completed",
            call_id: "call_1",
            name: "get_weather",
            arguments: '{"city":"Paris"}'
        }
    ],
    usage: {
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 40 },
        output_tokens: 30,
        output_tokens_details: { reasoning_tokens: 12 },
        total_tokens: 130
    }
};

test("parses a Responses object into the IR", () => {
    const ir = openAiResponsesUpstream.parseResponse(providerResponse);
    assert.equal(ir.id, "resp_abc");
    assert.deepEqual(ir.content, [
        { type: "thinking", text: "First.\n\nSecond." },
        { type: "text", text: "Let me look." },
        {
            type: "tool_use",
            id: "call_1",
            name: "get_weather",
            input: { city: "Paris" }
        }
    ]);
    assert.equal(ir.stopReason, "tool_use");
    assert.deepEqual(ir.usage, {
        inputTokens: 60,
        outputTokens: 30,
        cacheReadTokens: 40,
        cacheWriteTokens: 0,
        reasoningTokens: 12
    });
});

test("incomplete and refusal responses map to their stop reasons", () => {
    const incomplete = openAiResponsesUpstream.parseResponse({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: []
    });
    assert.equal(incomplete.stopReason, "max_tokens");
    const filtered = openAiResponsesUpstream.parseResponse({
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
        output: []
    });
    assert.equal(filtered.stopReason, "content_filter");
    const refusal = openAiResponsesUpstream.parseResponse({
        status: "completed",
        output: [
            {
                type: "message",
                role: "assistant",
                content: [{ type: "refusal", refusal: "No." }]
            }
        ]
    });
    assert.equal(refusal.stopReason, "refusal");
    assert.deepEqual(refusal.content, [{ type: "text", text: "No." }]);
});

test("renders an IR response as a Responses object", () => {
    const ir = openAiResponsesUpstream.parseResponse(providerResponse);
    const out = openAiResponsesClient.renderResponse(ir, responseCtx) as any;
    assert.equal(out.id, "resp_abc");
    assert.equal(out.object, "response");
    assert.equal(out.status, "completed");
    assert.equal(out.incomplete_details, null);
    assert.equal(out.error, null);
    assert.equal(out.model, "my-alias");
    assert.equal(typeof out.created_at, "number");
    assert.deepEqual(
        out.output.map((o: any) => o.type),
        ["reasoning", "message", "function_call"]
    );
    assert.deepEqual(out.output[0].summary, [
        { type: "summary_text", text: "First.\n\nSecond." }
    ]);
    assert.deepEqual(out.output[1].content, [
        { type: "output_text", text: "Let me look.", annotations: [] }
    ]);
    assert.match(out.output[2].id, /^fc_/);
    assert.equal(out.output[2].call_id, "call_1");
    assert.equal(out.output[2].arguments, '{"city":"Paris"}');
    assert.deepEqual(out.usage, providerResponse.usage);

    // Parsing our own output gives the same IR back.
    const again = openAiResponsesUpstream.parseResponse(out);
    assert.deepEqual(again.content, ir.content);
    assert.deepEqual(again.usage, ir.usage);
});

test("a max_tokens stop renders as an incomplete response", () => {
    const out = openAiResponsesClient.renderResponse(
        {
            id: "x",
            model: "m",
            content: [{ type: "text", text: "cut" }],
            stopReason: "max_tokens",
            usage: {
                inputTokens: 1,
                outputTokens: 2,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                reasoningTokens: 0
            }
        },
        responseCtx
    ) as any;
    assert.match(out.id, /^resp_/);
    assert.equal(out.status, "incomplete");
    assert.deepEqual(out.incomplete_details, { reason: "max_output_tokens" });
});

// Recorded-style provider stream: reasoning summary with two parts, text,
// then a function call, then response.completed.
const streamEvents: Record<string, unknown>[] = [
    {
        type: "response.created",
        response: {
            id: "resp_s1",
            object: "response",
            status: "in_progress",
            model: "gpt-5-mini",
            output: [],
            usage: null
        }
    },
    {
        type: "response.in_progress",
        response: { id: "resp_s1", status: "in_progress", output: [] }
    },
    {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "rs_1", type: "reasoning", summary: [] }
    },
    {
        type: "response.reasoning_summary_part.added",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
        part: { type: "summary_text", text: "" }
    },
    {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
        delta: "Think "
    },
    {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
        delta: "hard."
    },
    {
        type: "response.reasoning_summary_part.added",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 1,
        part: { type: "summary_text", text: "" }
    },
    {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 1,
        delta: "Again."
    },
    {
        type: "response.output_item.done",
        output_index: 0,
        item: { id: "rs_1", type: "reasoning", summary: [] }
    },
    {
        type: "response.output_item.added",
        output_index: 1,
        item: {
            id: "msg_1",
            type: "message",
            status: "in_progress",
            role: "assistant",
            content: []
        }
    },
    {
        type: "response.content_part.added",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] }
    },
    {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
        delta: "Héllo "
    },
    {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
        delta: "wörld"
    },
    {
        type: "response.output_text.done",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
        text: "Héllo wörld"
    },
    {
        type: "response.output_item.done",
        output_index: 1,
        item: { id: "msg_1", type: "message", status: "completed" }
    },
    {
        type: "response.output_item.added",
        output_index: 2,
        item: {
            id: "fc_1",
            type: "function_call",
            status: "in_progress",
            call_id: "call_1",
            name: "get_weather",
            arguments: ""
        }
    },
    {
        type: "response.function_call_arguments.delta",
        item_id: "fc_1",
        output_index: 2,
        delta: '{"city":'
    },
    {
        type: "response.function_call_arguments.delta",
        item_id: "fc_1",
        output_index: 2,
        delta: '"Paris"}'
    },
    {
        type: "response.function_call_arguments.done",
        item_id: "fc_1",
        output_index: 2,
        arguments: '{"city":"Paris"}'
    },
    {
        type: "response.output_item.done",
        output_index: 2,
        item: {
            id: "fc_1",
            type: "function_call",
            call_id: "call_1",
            name: "get_weather",
            arguments: '{"city":"Paris"}'
        }
    },
    {
        type: "response.completed",
        response: {
            id: "resp_s1",
            status: "completed",
            output: [],
            usage: {
                input_tokens: 50,
                input_tokens_details: { cached_tokens: 10 },
                output_tokens: 20,
                output_tokens_details: { reasoning_tokens: 5 },
                total_tokens: 70
            }
        }
    }
];

const streamBytes = new TextEncoder().encode(
    streamEvents
        .map(
            (e, i) =>
                `event: ${e.type}\r\ndata: ${JSON.stringify({ ...e, sequence_number: i })}\r\n\r\n`
        )
        .join("")
);

function toBytes(chunk: string | Uint8Array): Uint8Array {
    return typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
}

function sseBytes(data: unknown): Uint8Array {
    return toBytes(`data: ${JSON.stringify(data)}\n\n`);
}

function decodeInChunks(size: number): IrStreamEvent[] {
    const decoder = openAiResponsesUpstream.createStreamDecoder();
    const events: IrStreamEvent[] = [];
    for (let i = 0; i < streamBytes.length; i += size) {
        events.push(...decoder.push(streamBytes.slice(i, i + size)));
    }
    events.push(...decoder.end());
    return events;
}

const expectedStreamEvents: IrStreamEvent[] = [
    { type: "start", id: "resp_s1", model: "gpt-5-mini" },
    { type: "block_start", index: 0, block: { type: "thinking" } },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "Think " }
    },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "hard." }
    },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "\n\n" }
    },
    {
        type: "block_delta",
        index: 0,
        delta: { type: "thinking", text: "Again." }
    },
    { type: "block_stop", index: 0 },
    { type: "block_start", index: 1, block: { type: "text" } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "Héllo " } },
    { type: "block_delta", index: 1, delta: { type: "text", text: "wörld" } },
    { type: "block_stop", index: 1 },
    {
        type: "block_start",
        index: 2,
        block: { type: "tool_use", id: "call_1", name: "get_weather" }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: '{"city":' }
    },
    {
        type: "block_delta",
        index: 2,
        delta: { type: "tool_input", partialJson: '"Paris"}' }
    },
    { type: "block_stop", index: 2 },
    {
        type: "finish",
        stopReason: "tool_use",
        stopSequence: null,
        usage: {
            inputTokens: 40,
            outputTokens: 20,
            cacheReadTokens: 10,
            cacheWriteTokens: 0,
            reasoningTokens: 5
        }
    },
    { type: "end" }
];

test("decodes a Responses stream identically for any chunking", () => {
    const whole = decodeInChunks(streamBytes.length);
    assert.deepEqual(whole, expectedStreamEvents);
    assert.deepEqual(decodeInChunks(1), whole);
    assert.deepEqual(decodeInChunks(7), whole);
});

test("decodes response.incomplete and response.failed", () => {
    const decoder = openAiResponsesUpstream.createStreamDecoder();
    const incomplete = decoder.push(
        sseBytes({
            type: "response.incomplete",
            response: {
                id: "resp_2",
                status: "incomplete",
                incomplete_details: { reason: "max_output_tokens" }
            }
        })
    );
    assert.deepEqual(
        incomplete.map((e) => e.type),
        ["start", "finish", "end"]
    );
    assert.equal(
        (incomplete[1] as { stopReason: string }).stopReason,
        "max_tokens"
    );

    const failed = openAiResponsesUpstream.createStreamDecoder().push(
        sseBytes({
            type: "response.failed",
            response: { status: "failed", error: { message: "boom" } }
        })
    );
    assert.deepEqual(failed, [{ type: "error", message: "boom" }]);
});

function encodeAll(events: IrStreamEvent[]): Record<string, any>[] {
    const encoder = openAiResponsesClient.createStreamEncoder(responseCtx);
    assert.equal(encoder.contentType, "text/event-stream");
    const parser = new SseParser();
    const messages = events.flatMap((e) => parser.push(encoder.encode(e)));
    messages.push(...parser.end());
    return messages.map((m) => {
        const data = JSON.parse(m.data);
        assert.equal(m.event, data.type);
        return data;
    });
}

test("encodes normalized IR events as the Responses event sequence", () => {
    const events: IrStreamEvent[] = [
        { type: "start", id: "resp_s1", model: "gpt-5-mini" },
        { type: "block_start", index: 0, block: { type: "thinking" } },
        {
            type: "block_delta",
            index: 0,
            delta: { type: "thinking", text: "Hmm" }
        },
        { type: "block_stop", index: 0 },
        { type: "block_start", index: 1, block: { type: "text" } },
        { type: "block_delta", index: 1, delta: { type: "text", text: "Hi " } },
        {
            type: "block_delta",
            index: 1,
            delta: { type: "text", text: "there" }
        },
        { type: "block_stop", index: 1 },
        {
            type: "block_start",
            index: 2,
            block: { type: "tool_use", id: "call_1", name: "get_weather" }
        },
        {
            type: "block_delta",
            index: 2,
            delta: { type: "tool_input", partialJson: '{"city":"Paris"}' }
        },
        { type: "block_stop", index: 2 },
        {
            type: "finish",
            stopReason: "tool_use",
            usage: {
                inputTokens: 40,
                outputTokens: 20,
                cacheReadTokens: 10,
                cacheWriteTokens: 0,
                reasoningTokens: 5
            }
        },
        { type: "end" }
    ];
    const out = encodeAll(events);
    assert.deepEqual(
        out.map((e) => e.type),
        [
            "response.created",
            "response.in_progress",
            "response.output_item.added",
            "response.reasoning_summary_part.added",
            "response.reasoning_summary_text.delta",
            "response.reasoning_summary_text.done",
            "response.reasoning_summary_part.done",
            "response.output_item.done",
            "response.output_item.added",
            "response.content_part.added",
            "response.output_text.delta",
            "response.output_text.delta",
            "response.output_text.done",
            "response.content_part.done",
            "response.output_item.done",
            "response.output_item.added",
            "response.function_call_arguments.delta",
            "response.function_call_arguments.done",
            "response.output_item.done",
            "response.completed"
        ]
    );
    assert.deepEqual(
        out.map((e) => e.sequence_number),
        out.map((_, i) => i)
    );
    assert.equal(out[0].response.id, "resp_s1");
    assert.equal(out[0].response.status, "in_progress");
    assert.equal(out[12].text, "Hi there");
    assert.deepEqual(out[13].part, {
        type: "output_text",
        text: "Hi there",
        annotations: []
    });

    const final = out[out.length - 1].response;
    assert.equal(final.id, "resp_s1");
    assert.equal(final.status, "completed");
    assert.equal(final.model, "my-alias");
    assert.deepEqual(final.usage, {
        input_tokens: 50,
        input_tokens_details: { cached_tokens: 10 },
        output_tokens: 20,
        output_tokens_details: { reasoning_tokens: 5 },
        total_tokens: 70
    });
    assert.deepEqual(
        final.output.map((o: any) => o.type),
        ["reasoning", "message", "function_call"]
    );
    assert.deepEqual(final.output[0].summary, [
        { type: "summary_text", text: "Hmm" }
    ]);
    assert.equal(final.output[1].status, "completed");
    assert.deepEqual(final.output[1].content, [
        { type: "output_text", text: "Hi there", annotations: [] }
    ]);
    assert.equal(final.output[2].call_id, "call_1");
    assert.equal(final.output[2].arguments, '{"city":"Paris"}');
    assert.equal(final.output[2].status, "completed");

    // Item ids line up between added/delta/done events.
    const added = out.filter((e) => e.type === "response.output_item.added");
    assert.deepEqual(
        added.map((e) => e.item.id),
        final.output.map((o: any) => o.id)
    );

    // Our own stream decodes back into the same content.
    const decoder = openAiResponsesUpstream.createStreamDecoder();
    const encoder = openAiResponsesClient.createStreamEncoder(responseCtx);
    const roundTrip = events.flatMap((e) =>
        decoder.push(toBytes(encoder.encode(e)))
    );
    assert.deepEqual(
        roundTrip.filter((e) => e.type !== "start"),
        events
            .filter((e) => e.type !== "start")
            .map((e) =>
                e.type === "finish" ? { ...e, stopSequence: null } : e
            )
    );
});

test("encodes max_tokens as response.incomplete and errors as response.failed", () => {
    const incomplete = encodeAll([
        { type: "start" },
        { type: "finish", stopReason: "max_tokens" },
        { type: "end" }
    ]);
    const last = incomplete[incomplete.length - 1];
    assert.equal(last.type, "response.incomplete");
    assert.equal(last.response.status, "incomplete");
    assert.deepEqual(last.response.incomplete_details, {
        reason: "max_output_tokens"
    });

    const failed = encodeAll([
        { type: "start" },
        { type: "error", message: "upstream broke" },
        { type: "end" }
    ]);
    assert.deepEqual(
        failed.map((e) => e.type),
        ["response.created", "response.in_progress", "error", "response.failed"]
    );
    assert.equal(failed[2].message, "upstream broke");
    assert.equal(failed[3].response.status, "failed");
    assert.equal(failed[3].response.error.message, "upstream broke");
});

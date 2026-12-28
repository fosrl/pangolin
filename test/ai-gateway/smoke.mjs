#!/usr/bin/env node
// Smoke test for AI gateway API translation: sends every client format
// (OpenAI Chat, OpenAI Responses, Anthropic Messages, Gemini, Bedrock
// Converse) to every target model through the gateway, streaming and not,
// with tools, tool results, structured output and reasoning, and checks the
// answer comes back in the client's own format.
//
// Copy config.example.json to config.json and fill it in first.
//
// Usage:
//   node smoke.mjs                      # everything in config.json
//   node smoke.mjs --config other.json
//   node smoke.mjs --target bedrock     # targets whose name contains this
//   node smoke.mjs --client anthropic   # client formats containing this
//   node smoke.mjs --test tool          # tests whose name contains this
//   node smoke.mjs --concurrency 2 --timeout 60000
//
// Failures are written to ./results/<target>__<client>__<test>.txt with
// the request, response status, headers and body.

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const config = JSON.parse(
    await readFile(args.config ?? join(here, "config.json"), "utf8")
);
const RESULTS_DIR = join(here, "results");
const TIMEOUT_MS = Number(args.timeout ?? 120_000);

// ---------------------------------------------------------------- fixtures

const PROMPT_TEXT =
    'Repeat this word back exactly, with nothing else: "pong"';
const PROMPT_TOOL =
    "What's the weather in Paris right now? Use the get_weather tool.";
const PROMPT_JSON =
    "Give a plausible current weather report for Paris as JSON with the city and the temperature in Celsius.";
const PROMPT_REASON = "What is 17 * 23? Answer with just the number.";
const TOOL_RESULT = "18 degrees Celsius and sunny";

const TOOL = {
    name: "get_weather",
    description: "Get the current weather for a city",
    schema: {
        type: "object",
        properties: { city: { type: "string", description: "City name" } },
        required: ["city"]
    }
};

const JSON_SCHEMA = {
    type: "object",
    properties: {
        city: { type: "string" },
        temperature_c: { type: "number" }
    },
    required: ["city", "temperature_c"],
    additionalProperties: false
};

// What each test expects back. `result` is the normalized answer:
// { text, thinking, toolCalls: [{ name, args }] }
const TESTS = {
    text: {
        stream: false,
        check: (r) => expectText(r, /pong/i)
    },
    "text-stream": {
        stream: true,
        check: (r) => expectText(r, /pong/i)
    },
    tool: {
        stream: false,
        check: expectWeatherCall
    },
    "tool-stream": {
        stream: true,
        check: expectWeatherCall
    },
    "tool-result": {
        stream: false,
        check: (r) => expectText(r, /18/)
    },
    "tool-result-stream": {
        stream: true,
        check: (r) => expectText(r, /18/)
    },
    json: {
        stream: false,
        check: expectWeatherJson
    },
    "json-stream": {
        stream: true,
        check: expectWeatherJson
    },
    reasoning: {
        stream: false,
        check: (r) => expectText(r, /391/)
    },
    "reasoning-stream": {
        stream: true,
        check: (r) => expectText(r, /391/)
    }
};

function expectText(r, pattern) {
    if (!r.text?.trim()) return "no text in the answer";
    if (!pattern.test(r.text)) {
        return `answer doesn't match ${pattern}: ${clip(r.text)}`;
    }
    return null;
}

function expectWeatherCall(r) {
    const call = r.toolCalls.find((c) => c.name === "get_weather");
    if (!call) {
        return `no get_weather call (calls: ${JSON.stringify(r.toolCalls)}, text: ${clip(r.text)})`;
    }
    const args = typeof call.args === "string" ? safeJson(call.args) : call.args;
    if (!args || typeof args !== "object") {
        return `tool arguments aren't a JSON object: ${clip(String(call.args))}`;
    }
    if (!/paris/i.test(String(args.city ?? ""))) {
        return `tool arguments have no city Paris: ${JSON.stringify(args)}`;
    }
    return null;
}

function expectWeatherJson(r) {
    const json = safeJson(stripFence(r.text ?? ""));
    if (!json) return `answer isn't JSON: ${clip(r.text)}`;
    if (typeof json.city !== "string") return `no city: ${clip(r.text)}`;
    if (typeof json.temperature_c !== "number") {
        return `no numeric temperature_c: ${clip(r.text)}`;
    }
    return null;
}

// ---------------------------------------------------------------- clients
// Each client builds the request for a test (or returns null when the
// format has no way to express it) and reads its own response format.

const CLIENTS = {
    openai_chat: {
        build(test, model, stream, KEY) {
            const body = { model, max_completion_tokens: 1024 };
            const user = (content) => [{ role: "user", content }];
            const tools = [
                {
                    type: "function",
                    function: {
                        name: TOOL.name,
                        description: TOOL.description,
                        parameters: TOOL.schema
                    }
                }
            ];
            switch (kind(test)) {
                case "text":
                    body.messages = user(PROMPT_TEXT);
                    break;
                case "tool":
                    body.messages = user(PROMPT_TOOL);
                    body.tools = tools;
                    body.tool_choice = "required";
                    break;
                case "tool-result":
                    body.tools = tools;
                    body.messages = [
                        ...user(PROMPT_TOOL),
                        {
                            role: "assistant",
                            content: null,
                            tool_calls: [
                                {
                                    id: "call_1",
                                    type: "function",
                                    function: {
                                        name: TOOL.name,
                                        arguments: '{"city":"Paris"}'
                                    }
                                }
                            ]
                        },
                        {
                            role: "tool",
                            tool_call_id: "call_1",
                            content: TOOL_RESULT
                        }
                    ];
                    break;
                case "json":
                    body.messages = user(PROMPT_JSON);
                    body.response_format = {
                        type: "json_schema",
                        json_schema: {
                            name: "weather",
                            strict: true,
                            schema: JSON_SCHEMA
                        }
                    };
                    break;
                case "reasoning":
                    body.messages = user(PROMPT_REASON);
                    body.reasoning_effort = "low";
                    body.max_completion_tokens = 4096;
                    break;
            }
            if (stream) {
                body.stream = true;
                body.stream_options = { include_usage: true };
            }
            return {
                path: "/v1/chat/completions",
                headers: { authorization: `Bearer ${KEY}` },
                body
            };
        },
        parse(json) {
            const msg = json.choices?.[0]?.message ?? {};
            return {
                text: msg.content ?? "",
                thinking: msg.reasoning_content ?? "",
                toolCalls: (msg.tool_calls ?? []).map((c) => ({
                    name: c.function?.name,
                    args: c.function?.arguments
                }))
            };
        },
        parseStream(events) {
            let text = "";
            let thinking = "";
            const calls = [];
            for (const { data } of events) {
                if (data === "[DONE]") continue;
                const json = safeJson(data);
                if (!json) throw new Error(`bad SSE data: ${clip(data)}`);
                if (json.error) throw new Error(JSON.stringify(json.error));
                const delta = json.choices?.[0]?.delta ?? {};
                text += delta.content ?? "";
                thinking += delta.reasoning_content ?? "";
                for (const tc of delta.tool_calls ?? []) {
                    const i = tc.index ?? 0;
                    calls[i] ??= { name: "", args: "" };
                    if (tc.function?.name) calls[i].name += tc.function.name;
                    calls[i].args += tc.function?.arguments ?? "";
                }
            }
            return { text, thinking, toolCalls: calls.filter(Boolean) };
        }
    },

    openai_responses: {
        build(test, model, stream, KEY) {
            const body = { model, max_output_tokens: 1024, store: false };
            const tools = [
                {
                    type: "function",
                    name: TOOL.name,
                    description: TOOL.description,
                    parameters: TOOL.schema
                }
            ];
            switch (kind(test)) {
                case "text":
                    body.input = PROMPT_TEXT;
                    break;
                case "tool":
                    body.input = PROMPT_TOOL;
                    body.tools = tools;
                    body.tool_choice = "required";
                    break;
                case "tool-result":
                    body.tools = tools;
                    body.input = [
                        { role: "user", content: PROMPT_TOOL },
                        {
                            type: "function_call",
                            call_id: "call_1",
                            name: TOOL.name,
                            arguments: '{"city":"Paris"}'
                        },
                        {
                            type: "function_call_output",
                            call_id: "call_1",
                            output: TOOL_RESULT
                        }
                    ];
                    break;
                case "json":
                    body.input = PROMPT_JSON;
                    body.text = {
                        format: {
                            type: "json_schema",
                            name: "weather",
                            strict: true,
                            schema: JSON_SCHEMA
                        }
                    };
                    break;
                case "reasoning":
                    body.input = PROMPT_REASON;
                    body.reasoning = { effort: "low" };
                    body.max_output_tokens = 4096;
                    break;
            }
            if (stream) body.stream = true;
            return {
                path: "/v1/responses",
                headers: { authorization: `Bearer ${KEY}` },
                body
            };
        },
        parse(json) {
            let text = "";
            const toolCalls = [];
            for (const item of json.output ?? []) {
                if (item.type === "message") {
                    for (const part of item.content ?? []) {
                        if (part.type === "output_text") text += part.text;
                    }
                } else if (item.type === "function_call") {
                    toolCalls.push({ name: item.name, args: item.arguments });
                }
            }
            return { text, thinking: "", toolCalls };
        },
        parseStream(events) {
            let text = "";
            let completed = null;
            const calls = new Map();
            for (const { data } of events) {
                const json = safeJson(data);
                if (!json) throw new Error(`bad SSE data: ${clip(data)}`);
                switch (json.type) {
                    case "response.output_text.delta":
                        text += json.delta ?? "";
                        break;
                    case "response.output_item.added":
                        if (json.item?.type === "function_call") {
                            calls.set(json.item.id ?? json.output_index, {
                                name: json.item.name,
                                args: json.item.arguments ?? ""
                            });
                        }
                        break;
                    case "response.function_call_arguments.delta": {
                        const call = calls.get(json.item_id ?? json.output_index);
                        if (call) call.args += json.delta ?? "";
                        break;
                    }
                    case "response.completed":
                        completed = json.response;
                        break;
                    case "error":
                    case "response.failed":
                        throw new Error(JSON.stringify(json));
                }
            }
            if (!completed) throw new Error("no response.completed event");
            // The streamed deltas should match the final response.
            const final = CLIENTS.openai_responses.parse(completed);
            if (final.text !== text) {
                throw new Error(
                    `streamed text differs from response.completed: ${clip(text)} vs ${clip(final.text)}`
                );
            }
            return { text, thinking: "", toolCalls: [...calls.values()] };
        }
    },

    anthropic_messages: {
        build(test, model, stream, KEY) {
            const body = { model, max_tokens: 1024 };
            const user = (content) => [{ role: "user", content }];
            const tools = [
                {
                    name: TOOL.name,
                    description: TOOL.description,
                    input_schema: TOOL.schema
                }
            ];
            switch (kind(test)) {
                case "text":
                    body.messages = user(PROMPT_TEXT);
                    break;
                case "tool":
                    body.messages = user(PROMPT_TOOL);
                    body.tools = tools;
                    body.tool_choice = { type: "any" };
                    break;
                case "tool-result":
                    body.tools = tools;
                    body.messages = [
                        ...user(PROMPT_TOOL),
                        {
                            role: "assistant",
                            content: [
                                {
                                    type: "tool_use",
                                    id: "toolu_1",
                                    name: TOOL.name,
                                    input: { city: "Paris" }
                                }
                            ]
                        },
                        {
                            role: "user",
                            content: [
                                {
                                    type: "tool_result",
                                    tool_use_id: "toolu_1",
                                    content: TOOL_RESULT
                                }
                            ]
                        }
                    ];
                    break;
                case "json":
                    body.messages = user(PROMPT_JSON);
                    body.output_config = {
                        format: { type: "json_schema", schema: JSON_SCHEMA }
                    };
                    break;
                case "reasoning":
                    body.messages = user(PROMPT_REASON);
                    // Current form: Claude 4.7+ reject budget_tokens, and
                    // a native (untranslated) call isn't rewritten.
                    body.thinking = { type: "adaptive" };
                    body.output_config = { effort: "low" };
                    body.max_tokens = 4096;
                    break;
            }
            if (stream) body.stream = true;
            return {
                path: "/v1/messages",
                headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01" },
                body
            };
        },
        parse(json) {
            let text = "";
            let thinking = "";
            const toolCalls = [];
            for (const block of json.content ?? []) {
                if (block.type === "text") text += block.text;
                else if (block.type === "thinking") thinking += block.thinking;
                else if (block.type === "tool_use") {
                    toolCalls.push({ name: block.name, args: block.input });
                }
            }
            return { text, thinking, toolCalls };
        },
        parseStream(events) {
            let text = "";
            let thinking = "";
            const blocks = [];
            let sawStop = false;
            for (const { event, data } of events) {
                const json = safeJson(data);
                if (!json) throw new Error(`bad SSE data: ${clip(data)}`);
                if (event && json.type && event !== json.type) {
                    throw new Error(
                        `event name ${event} doesn't match type ${json.type}`
                    );
                }
                switch (json.type) {
                    case "content_block_start":
                        blocks[json.index] = { ...json.content_block, json: "" };
                        break;
                    case "content_block_delta": {
                        const b = blocks[json.index];
                        if (!b) throw new Error(`delta for unopened block ${json.index}`);
                        const d = json.delta ?? {};
                        if (d.type === "text_delta") text += d.text;
                        if (d.type === "thinking_delta") thinking += d.thinking;
                        if (d.type === "input_json_delta") b.json += d.partial_json;
                        break;
                    }
                    case "message_stop":
                        sawStop = true;
                        break;
                    case "error":
                        throw new Error(JSON.stringify(json.error));
                }
            }
            if (!sawStop) throw new Error("no message_stop event");
            const toolCalls = blocks
                .filter((b) => b?.type === "tool_use")
                .map((b) => ({ name: b.name, args: b.json || "{}" }));
            return { text, thinking, toolCalls };
        }
    },

    gemini: {
        build(test, model, stream, KEY) {
            const generationConfig = { maxOutputTokens: 1024 };
            const body = { generationConfig };
            const user = (text) => ({ role: "user", parts: [{ text }] });
            const tools = [
                {
                    functionDeclarations: [
                        {
                            name: TOOL.name,
                            description: TOOL.description,
                            parameters: TOOL.schema
                        }
                    ]
                }
            ];
            switch (kind(test)) {
                case "text":
                    body.contents = [user(PROMPT_TEXT)];
                    break;
                case "tool":
                    body.contents = [user(PROMPT_TOOL)];
                    body.tools = tools;
                    body.toolConfig = {
                        functionCallingConfig: { mode: "ANY" }
                    };
                    break;
                case "tool-result":
                    body.tools = tools;
                    body.contents = [
                        user(PROMPT_TOOL),
                        {
                            role: "model",
                            parts: [
                                {
                                    functionCall: {
                                        name: TOOL.name,
                                        args: { city: "Paris" }
                                    },
                                    // Gemini 3 requires the signature it sent
                                    // with the call; a real client echoes it.
                                    // This is Google's documented placeholder
                                    // for history it didn't produce.
                                    thoughtSignature:
                                        "skip_thought_signature_validator"
                                }
                            ]
                        },
                        {
                            role: "user",
                            parts: [
                                {
                                    functionResponse: {
                                        name: TOOL.name,
                                        response: { result: TOOL_RESULT }
                                    }
                                }
                            ]
                        }
                    ];
                    break;
                case "json":
                    body.contents = [user(PROMPT_JSON)];
                    generationConfig.responseMimeType = "application/json";
                    generationConfig.responseJsonSchema = JSON_SCHEMA;
                    break;
                case "reasoning":
                    body.contents = [user(PROMPT_REASON)];
                    generationConfig.thinkingConfig = { thinkingBudget: 1024 };
                    generationConfig.maxOutputTokens = 4096;
                    break;
            }
            const m = encodeURIComponent(model);
            return {
                path: stream
                    ? `/v1beta/models/${m}:streamGenerateContent?alt=sse`
                    : `/v1beta/models/${m}:generateContent`,
                headers: { "x-goog-api-key": KEY },
                body
            };
        },
        parse(json) {
            const out = { text: "", thinking: "", toolCalls: [] };
            addGeminiParts(out, json);
            return out;
        },
        parseStream(events) {
            const out = { text: "", thinking: "", toolCalls: [] };
            for (const { data } of events) {
                const json = safeJson(data);
                if (!json) throw new Error(`bad SSE data: ${clip(data)}`);
                if (json.error) throw new Error(JSON.stringify(json.error));
                addGeminiParts(out, json);
            }
            return out;
        }
    },

    bedrock_converse: {
        build(test, model, stream, KEY) {
            const body = { inferenceConfig: { maxTokens: 1024 } };
            const user = (text) => ({ role: "user", content: [{ text }] });
            const toolConfig = {
                tools: [
                    {
                        toolSpec: {
                            name: TOOL.name,
                            description: TOOL.description,
                            inputSchema: { json: TOOL.schema }
                        }
                    }
                ]
            };
            switch (kind(test)) {
                case "text":
                    body.messages = [user(PROMPT_TEXT)];
                    break;
                case "tool":
                    body.messages = [user(PROMPT_TOOL)];
                    body.toolConfig = { ...toolConfig, toolChoice: { any: {} } };
                    break;
                case "tool-result":
                    body.toolConfig = toolConfig;
                    body.messages = [
                        user(PROMPT_TOOL),
                        {
                            role: "assistant",
                            content: [
                                {
                                    toolUse: {
                                        toolUseId: "tooluse_1",
                                        name: TOOL.name,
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
                                        content: [{ text: TOOL_RESULT }]
                                    }
                                }
                            ]
                        }
                    ];
                    break;
                case "json":
                    // Converse has no response-format setting.
                    return null;
                case "reasoning":
                    body.messages = [user(PROMPT_REASON)];
                    body.additionalModelRequestFields = {
                        thinking: { type: "enabled", budget_tokens: 1024 }
                    };
                    body.inferenceConfig.maxTokens = 4096;
                    break;
            }
            const m = encodeURIComponent(model);
            return {
                path: `/model/${m}/${stream ? "converse-stream" : "converse"}`,
                headers: { authorization: `Bearer ${KEY}` },
                body,
                binaryStream: stream
            };
        },
        parse(json) {
            const out = { text: "", thinking: "", toolCalls: [] };
            for (const block of json.output?.message?.content ?? []) {
                if (block.text) out.text += block.text;
                if (block.reasoningContent?.reasoningText?.text) {
                    out.thinking += block.reasoningContent.reasoningText.text;
                }
                if (block.toolUse) {
                    out.toolCalls.push({
                        name: block.toolUse.name,
                        args: block.toolUse.input
                    });
                }
            }
            return out;
        },
        parseEventStream(messages) {
            const out = { text: "", thinking: "", toolCalls: [] };
            const tools = new Map();
            let sawStop = false;
            for (const { headers, payload } of messages) {
                const type = headers[":event-type"];
                if (headers[":message-type"] === "exception") {
                    throw new Error(`${headers[":exception-type"]}: ${payload}`);
                }
                const json = safeJson(payload) ?? {};
                if (type === "contentBlockStart" && json.start?.toolUse) {
                    tools.set(json.contentBlockIndex, {
                        name: json.start.toolUse.name,
                        args: ""
                    });
                } else if (type === "contentBlockDelta") {
                    const d = json.delta ?? {};
                    if (d.text) out.text += d.text;
                    if (d.reasoningContent?.text) out.thinking += d.reasoningContent.text;
                    if (d.toolUse) {
                        const t = tools.get(json.contentBlockIndex);
                        if (!t) throw new Error("toolUse delta for unopened block");
                        t.args += d.toolUse.input ?? "";
                    }
                } else if (type === "messageStop") {
                    sawStop = true;
                }
            }
            if (!sawStop) throw new Error("no messageStop event");
            out.toolCalls = [...tools.values()];
            return out;
        }
    }
};

function addGeminiParts(out, json) {
    for (const part of json.candidates?.[0]?.content?.parts ?? []) {
        if (part.text && part.thought) out.thinking += part.text;
        else if (part.text) out.text += part.text;
        if (part.functionCall) {
            out.toolCalls.push({
                name: part.functionCall.name,
                args: part.functionCall.args
            });
        }
    }
}

// ---------------------------------------------------------------- runner

// Direct mode: requests go straight to the gateway's own port (3005),
// skipping Traefik and Badger, so the headers they would add are sent here:
// the trust token, the resource type and the resource's host (p-host).
const DIRECT = config.direct?.enabled ? config.direct : null;

function gatewayFor(target) {
    if (DIRECT) {
        const headers = {
            "X-Pangolin-Ai-Gateway-Auth": DIRECT.trustToken,
            "X-Pangolin-Ai-Gateway-Resource-Type":
                target.resourceType ?? DIRECT.resourceType ?? "resource",
            "p-host": target.host ?? DIRECT.host
        };
        // Optional: what Badger would send after checking a virtual key,
        // so usage and budgets are attributed to it.
        const keyId = target.virtualApiKeyId ?? DIRECT.virtualApiKeyId;
        if (keyId) headers["Remote-Virtual-Api-Key-Id"] = String(keyId);
        return {
            base: DIRECT.url.replace(/\/+$/, ""),
            key: target.apiKey ?? config.apiKey ?? "direct",
            headers,
            label: `${DIRECT.url} (p-host ${headers["p-host"]})`
        };
    }
    const base = (target.gatewayUrl ?? config.gatewayUrl).replace(/\/+$/, "");
    return {
        base,
        key: target.apiKey ?? config.apiKey,
        headers: {},
        label: base
    };
}

async function runOne(target, clientName, testName) {
    const client = CLIENTS[clientName];
    const test = TESTS[testName];
    const gw = gatewayFor(target);
    const base = gw.base;
    const req = client.build(testName, target.model, test.stream, gw.key);
    if (!req) return { status: "skip", reason: "not expressible in this format" };

    const url = base + req.path;
    const started = Date.now();
    const log = { url, request: req.body };
    let res;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...req.headers,
                ...gw.headers
            },
            body: JSON.stringify(req.body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch (e) {
        return fail(log, `request failed: ${e.message}`);
    }
    log.status = res.status;
    log.headers = Object.fromEntries(res.headers);
    const info = {
        translated: res.headers.get("x-pangolin-translated") ?? "native",
        dropped: res.headers.get("x-pangolin-dropped-params") ?? ""
    };

    let raw;
    try {
        raw = Buffer.from(await res.arrayBuffer());
    } catch (e) {
        return fail(log, `reading body failed: ${e.message}`, info);
    }
    log.body = req.binaryStream && res.ok ? hexdumpish(raw) : raw.toString("utf8");
    const ms = Date.now() - started;

    if (!res.ok) {
        return fail(log, `HTTP ${res.status}: ${clip(raw.toString("utf8"), 300)}`, info);
    }

    let result;
    try {
        const type = res.headers.get("content-type") ?? "";
        if (req.binaryStream) {
            if (!type.includes("amazon.eventstream")) {
                throw new Error(`expected an AWS event stream, got ${type}`);
            }
            result = client.parseEventStream(decodeEventStream(raw));
        } else if (test.stream) {
            if (!type.includes("text/event-stream")) {
                throw new Error(`expected text/event-stream, got ${type}`);
            }
            result = client.parseStream(parseSse(raw.toString("utf8")));
        } else {
            const json = JSON.parse(raw.toString("utf8"));
            result = client.parse(json);
        }
    } catch (e) {
        return fail(log, `bad response: ${e.message}`, info);
    }
    log.parsed = result;

    const problem = test.check(result);
    if (problem) return fail(log, problem, info);
    return { status: "pass", ms, ...info };
}

function fail(log, reason, info = {}) {
    return { status: "fail", reason, log, ...info };
}

async function main() {
    if (DIRECT) {
        if (!DIRECT.trustToken || /PASTE/.test(DIRECT.trustToken)) {
            console.error(
                "Set direct.trustToken in config.json (see direct._help for how to get it)."
            );
            process.exit(2);
        }
        if (!DIRECT.host && config.targets.some((t) => !t.host)) {
            console.error("Set direct.host (the resource's domain) in config.json.");
            process.exit(2);
        }
        console.log(`Direct mode: ${DIRECT.url}, Traefik and Badger skipped.\n`);
    } else if (!config.apiKey || /PASTE/.test(config.apiKey)) {
        console.error("Set gatewayUrl and apiKey in config.json first.");
        process.exit(2);
    }
    const clients = (config.clients ?? Object.keys(CLIENTS)).filter(
        (c) => CLIENTS[c] && (!args.client || c.includes(args.client))
    );
    const tests = Object.keys(TESTS).filter(
        (t) => !args.test || t.includes(args.test)
    );
    const targets = config.targets.filter(
        (t) =>
            t.enabled !== false &&
            (!args.target ||
                t.name.toLowerCase().includes(args.target.toLowerCase()))
    );

    // /v1/models once per gateway.
    const gateways = new Map();
    for (const t of targets) {
        const gw = gatewayFor(t);
        gateways.set(gw.label, gw);
    }
    for (const [url, gw] of gateways) {
        const key = gw.key;
        for (const [label, headers] of [
            ["openai", { authorization: `Bearer ${key}` }],
            ["anthropic", { "x-api-key": key, "anthropic-version": "2023-06-01" }]
        ]) {
            try {
                const res = await fetch(`${gw.base}/v1/models`, {
                    headers: { ...headers, ...gw.headers },
                    signal: AbortSignal.timeout(30_000)
                });
                const json = await res.json().catch(() => null);
                const ids = (json?.data ?? []).map((m) => m.id);
                console.log(
                    `/v1/models (${label}) ${url}: HTTP ${res.status}, ${ids.length} models${ids.length ? `: ${ids.slice(0, 8).join(", ")}${ids.length > 8 ? ", ..." : ""}` : ""}`
                );
            } catch (e) {
                console.log(`/v1/models (${label}) ${url}: ${e.message}`);
            }
        }
    }
    console.log("");

    const jobs = [];
    for (const target of targets) {
        for (const client of clients) {
            for (const test of tests) jobs.push({ target, client, test });
        }
    }
    console.log(
        `Running ${jobs.length} checks: ${targets.length} targets x ${clients.length} clients x ${tests.length} tests\n`
    );

    await mkdir(RESULTS_DIR, { recursive: true });
    const results = [];
    let next = 0;
    const workers = Array.from(
        { length: Number(args.concurrency ?? 4) },
        async () => {
            while (next < jobs.length) {
                const job = jobs[next++];
                const r = await runOne(job.target, job.client, job.test);
                results.push({ ...job, ...r });
                const mark =
                    r.status === "pass" ? "PASS" : r.status === "skip" ? "skip" : "FAIL";
                const line = `${mark}  ${job.target.name} | ${job.client} | ${job.test}`;
                const extra =
                    r.status === "pass"
                        ? `  (${r.ms}ms, ${r.translated}${r.dropped ? `, dropped: ${r.dropped}` : ""})`
                        : r.status === "fail"
                          ? `\n      ${r.reason}${r.translated ? ` [${r.translated}]` : ""}`
                          : "";
                console.log(line + extra);
                if (r.status === "fail") {
                    const file = join(
                        RESULTS_DIR,
                        `${slug(job.target.name)}__${job.client}__${job.test}.txt`
                    );
                    await writeFile(file, formatLog(r), "utf8");
                }
            }
        }
    );
    await Promise.all(workers);

    // Summary grid: target x client, failures counted per cell.
    console.log("\nSummary (passed/run per target and client format):\n");
    const colW = Math.max(...clients.map((c) => c.length), 8) + 2;
    const nameW = Math.max(...targets.map((t) => t.name.length), 6) + 2;
    console.log("".padEnd(nameW) + clients.map((c) => c.padEnd(colW)).join(""));
    for (const t of targets) {
        let row = t.name.padEnd(nameW);
        for (const c of clients) {
            const cell = results.filter(
                (r) => r.target === t && r.client === c && r.status !== "skip"
            );
            const passed = cell.filter((r) => r.status === "pass").length;
            row += `${passed}/${cell.length}`.padEnd(colW);
        }
        console.log(row);
    }
    const failed = results.filter((r) => r.status === "fail").length;
    const passed = results.filter((r) => r.status === "pass").length;
    console.log(
        `\n${passed} passed, ${failed} failed, ${results.length - passed - failed} skipped.`
    );
    if (failed) console.log(`Failure details: ${RESULTS_DIR}`);
    await writeFile(
        join(RESULTS_DIR, "summary.json"),
        JSON.stringify(
            results.map(({ target, log, ...r }) => ({ target: target.name, ...r })),
            null,
            2
        )
    );
    process.exit(failed ? 1 : 0);
}

// ---------------------------------------------------------------- helpers

function kind(test) {
    return test.replace(/-stream$/, "");
}

function parseSse(text) {
    const events = [];
    for (const chunk of text.replace(/\r\n/g, "\n").split("\n\n")) {
        let event;
        const data = [];
        for (const line of chunk.split("\n")) {
            if (line.startsWith(":")) continue;
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) events.push({ event, data: data.join("\n") });
    }
    if (events.length === 0) throw new Error("stream had no events");
    return events;
}

// AWS event stream: [total len u32][headers len u32][prelude crc u32]
// [headers][payload][message crc u32]. CRCs aren't checked here.
function decodeEventStream(buf) {
    const messages = [];
    let off = 0;
    while (off + 12 <= buf.length) {
        const total = buf.readUInt32BE(off);
        const headersLen = buf.readUInt32BE(off + 4);
        if (total < 16 || off + total > buf.length) {
            throw new Error(`truncated event stream at byte ${off}`);
        }
        const headers = {};
        let h = off + 12;
        const hEnd = h + headersLen;
        while (h < hEnd) {
            const nameLen = buf.readUInt8(h);
            const name = buf.toString("utf8", h + 1, h + 1 + nameLen);
            h += 1 + nameLen;
            const type = buf.readUInt8(h);
            h += 1;
            if (type !== 7) throw new Error(`unsupported header type ${type}`);
            const len = buf.readUInt16BE(h);
            headers[name] = buf.toString("utf8", h + 2, h + 2 + len);
            h += 2 + len;
        }
        const payload = buf.toString("utf8", hEnd, off + total - 4);
        messages.push({ headers, payload });
        off += total;
    }
    if (messages.length === 0) throw new Error("event stream had no messages");
    return messages;
}

function hexdumpish(buf) {
    // Printable view of a binary event stream for the failure log.
    return buf.toString("latin1").replace(/[^\x20-\x7e\n]/g, ".");
}

function formatLog(r) {
    const l = r.log ?? {};
    return [
        `Reason: ${r.reason}`,
        `URL: ${l.url}`,
        `Translated: ${r.translated ?? "?"}  Dropped: ${r.dropped || "-"}`,
        "",
        "Request body:",
        JSON.stringify(l.request, null, 2),
        "",
        `Response status: ${l.status ?? "-"}`,
        "Response headers:",
        JSON.stringify(l.headers ?? {}, null, 2),
        "",
        "Response body:",
        l.body ?? "",
        "",
        l.parsed ? `Parsed: ${JSON.stringify(l.parsed, null, 2)}` : ""
    ].join("\n");
}

function safeJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function stripFence(text) {
    return text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
}

function clip(text, n = 160) {
    const s = String(text ?? "").replace(/\s+/g, " ");
    return s.length > n ? `${s.slice(0, n)}...` : s;
}

function slug(s) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--")) continue;
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) out[key] = true;
        else {
            out[key] = next;
            i++;
        }
    }
    return out;
}

await main();

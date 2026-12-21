import type {
    IrBlock,
    IrDocumentBlock,
    IrImageBlock,
    IrMessage,
    IrRequest,
    IrResponse,
    IrStopReason,
    IrStreamEvent,
    IrTextBlock,
    IrTool,
    IrToolChoice,
    IrToolResultBlock,
    IrToolUseBlock,
    IrUsage
} from "@server/lib/aiTranslation/ir";
import { emptyIrUsage } from "@server/lib/aiTranslation/ir";
import {
    looksLikeOpenAiReasoningModel,
    supportsReasoning,
    openAiReasoningEffort
} from "@server/lib/aiTranslation/modelFamily";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
import {
    TranslationError,
    type ClientAdapter,
    type RenderedRequest,
    type ResponseContext,
    type StreamDecoder,
    type StreamEncoder,
    type UpstreamAdapter
} from "@server/lib/aiTranslation/types";
import {
    asNumber,
    asString,
    budgetToEffort,
    imageSourceFromUrl,
    imageSourceToUrl,
    isRecord,
    effortUpToHigh,
    noteParam,
    parseCacheControl,
    noteUnknownKeys,
    nowSeconds,
    parseToolArguments,
    randomId,
    stringifyToolArguments,
    upstreamToolId
} from "@server/lib/aiTranslation/util";

// OpenAI Chat Completions (`POST /v1/chat/completions`), also spoken by most
// OpenAI-compatible servers (OpenRouter, vLLM, Ollama, LiteLLM, ...).

const KNOWN_REQUEST_KEYS = new Set([
    "messages",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "top_k",
    "stop",
    "seed",
    "frequency_penalty",
    "presence_penalty",
    "response_format",
    "reasoning_effort",
    "stream_options",
    "user",
    "n",
    // Accepted and ignored: no effect on what the model is asked.
    "store",
    "metadata",
    "service_tier",
    "safety_identifier",
    "prompt_cache_key"
]);

// ---------------------------------------------------------------------------
// Parsing (client side)

// Prompt caching: OpenAI caches automatically, but clients that target
// Claude through OpenAI-compatible gateways mark breakpoints with
// Anthropic's `cache_control`, on a content part, a whole message (its last
// part) or a tool. Those markers are kept so Anthropic-family providers
// still cache.

/** Marks the last block with a cache breakpoint. */
function markLastCached(blocks: IrBlock[], raw: unknown): void {
    const cache = parseCacheControl(raw);
    const last = blocks[blocks.length - 1];
    if (
        cache &&
        last &&
        last.type !== "thinking" &&
        last.type !== "redacted_thinking"
    ) {
        last.cache = cache;
    }
}

function parsePart(
    part: unknown,
    ignored: string[]
): IrTextBlock | IrImageBlock | IrDocumentBlock | null {
    const parsed = parsePartInner(part, ignored);
    if (parsed && isRecord(part)) {
        const cache = parseCacheControl(part.cache_control);
        if (cache) parsed.cache = cache;
    }
    return parsed;
}

function parsePartInner(
    part: unknown,
    ignored: string[]
): IrTextBlock | IrImageBlock | IrDocumentBlock | null {
    if (typeof part === "string") return { type: "text", text: part };
    if (!isRecord(part)) return null;
    switch (part.type) {
        case "text":
            return { type: "text", text: asString(part.text) ?? "" };
        case "refusal":
            return { type: "text", text: asString(part.refusal) ?? "" };
        case "image_url": {
            const url = isRecord(part.image_url)
                ? asString(part.image_url.url)
                : asString(part.image_url);
            return url
                ? { type: "image", source: imageSourceFromUrl(url) }
                : null;
        }
        case "file": {
            const file = isRecord(part.file) ? part.file : {};
            const data = asString(file.file_data);
            if (data) {
                return {
                    type: "document",
                    source: imageSourceFromUrl(
                        data.startsWith("data:")
                            ? data
                            : `data:application/pdf;base64,${data}`
                    ),
                    filename: asString(file.filename)
                };
            }
            noteParam(ignored, "content.file.file_id");
            return null;
        }
        default:
            noteParam(ignored, `content.${String(part.type)}`);
            return null;
    }
}

function parseParts(
    content: unknown,
    ignored: string[]
): Array<IrTextBlock | IrImageBlock | IrDocumentBlock> {
    if (typeof content === "string") {
        return content ? [{ type: "text", text: content }] : [];
    }
    if (!Array.isArray(content)) return [];
    const out: Array<IrTextBlock | IrImageBlock | IrDocumentBlock> = [];
    for (const part of content) {
        const parsed = parsePart(part, ignored);
        if (parsed) out.push(parsed);
    }
    return out;
}

function pushMessage(
    messages: IrMessage[],
    role: "user" | "assistant",
    blocks: IrBlock[]
) {
    if (blocks.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
        last.content.push(...blocks);
    } else {
        messages.push({ role, content: blocks });
    }
}

function parseToolChoice(raw: unknown): IrToolChoice | undefined {
    if (raw === "auto") return { type: "auto" };
    if (raw === "none") return { type: "none" };
    if (raw === "required") return { type: "required" };
    if (isRecord(raw)) {
        const fn = isRecord(raw.function) ? raw.function : {};
        const name = asString(fn.name) ?? asString(raw.name);
        if (name) return { type: "tool", name };
    }
    return undefined;
}

export function parseOpenAiChatRequest(body: any): IrRequest {
    if (!isRecord(body)) {
        throw new TranslationError("Request body must be a JSON object");
    }
    if (!Array.isArray(body.messages)) {
        throw new TranslationError("'messages' is a required property");
    }
    const ignored: string[] = [];
    noteUnknownKeys(body, KNOWN_REQUEST_KEYS, ignored);

    const system: IrTextBlock[] = [];
    const messages: IrMessage[] = [];
    // tool_call_id -> function name, so tool results can carry the name.
    const toolNames = new Map<string, string>();

    for (const m of body.messages) {
        if (!isRecord(m)) continue;
        switch (m.role) {
            case "system":
            case "developer": {
                const parts: IrTextBlock[] = [];
                for (const part of parseParts(m.content, ignored)) {
                    if (part.type === "text" && part.text) parts.push(part);
                }
                markLastCached(parts, m.cache_control);
                system.push(...parts);
                break;
            }
            case "user": {
                const parts = parseParts(m.content, ignored);
                markLastCached(parts, m.cache_control);
                pushMessage(messages, "user", parts);
                break;
            }
            case "assistant": {
                const blocks: IrBlock[] = [];
                const reasoning =
                    asString(m.reasoning_content) ?? asString(m.reasoning);
                if (reasoning) {
                    blocks.push({ type: "thinking", text: reasoning });
                }
                blocks.push(...parseParts(m.content, ignored));
                if (typeof m.refusal === "string" && m.refusal) {
                    blocks.push({ type: "text", text: m.refusal });
                }
                if (Array.isArray(m.tool_calls)) {
                    for (const call of m.tool_calls) {
                        if (!isRecord(call)) continue;
                        const fn = isRecord(call.function) ? call.function : {};
                        const id = asString(call.id) ?? randomId("call_");
                        const name = asString(fn.name) ?? "tool";
                        toolNames.set(id, name);
                        blocks.push({
                            type: "tool_use",
                            id,
                            name,
                            input: parseToolArguments(fn.arguments)
                        });
                    }
                } else if (isRecord(m.function_call)) {
                    const name = asString(m.function_call.name) ?? "tool";
                    toolNames.set(name, name);
                    blocks.push({
                        type: "tool_use",
                        id: name,
                        name,
                        input: parseToolArguments(m.function_call.arguments)
                    });
                }
                markLastCached(blocks, m.cache_control);
                pushMessage(messages, "assistant", blocks);
                break;
            }
            case "tool":
            case "function": {
                const id = asString(m.tool_call_id) ?? asString(m.name) ?? "";
                const result: IrToolResultBlock = {
                    type: "tool_result",
                    toolUseId: id,
                    name: toolNames.get(id) ?? asString(m.name),
                    content: parseParts(m.content, ignored)
                };
                const cache = parseCacheControl(m.cache_control);
                if (cache) result.cache = cache;
                pushMessage(messages, "user", [result]);
                break;
            }
        }
    }

    const tools: IrTool[] = [];
    if (Array.isArray(body.tools)) {
        for (const t of body.tools) {
            if (!isRecord(t)) continue;
            if (t.type !== "function" || !isRecord(t.function)) {
                noteParam(ignored, `tools.${String(t.type)}`);
                continue;
            }
            const cache = parseCacheControl(
                t.cache_control ?? t.function.cache_control
            );
            tools.push({
                name: asString(t.function.name) ?? "tool",
                description: asString(t.function.description),
                inputSchema: isRecord(t.function.parameters)
                    ? t.function.parameters
                    : { type: "object", properties: {} },
                ...(cache ? { cache } : {})
            });
        }
    }

    let responseFormat: IrRequest["responseFormat"];
    if (isRecord(body.response_format)) {
        const rf = body.response_format;
        if (rf.type === "json_object") {
            responseFormat = { type: "json_object" };
        } else if (rf.type === "json_schema" && isRecord(rf.json_schema)) {
            responseFormat = {
                type: "json_schema",
                name: asString(rf.json_schema.name) ?? "response",
                description: asString(rf.json_schema.description),
                schema: isRecord(rf.json_schema.schema)
                    ? rf.json_schema.schema
                    : {},
                strict: rf.json_schema.strict === true ? true : undefined
            };
        }
    }

    let reasoning: IrRequest["reasoning"];
    const effort = asString(body.reasoning_effort);
    if (effort === "none") {
        reasoning = { enabled: false };
    } else if (
        effort === "minimal" ||
        effort === "low" ||
        effort === "medium" ||
        effort === "high" ||
        effort === "xhigh"
    ) {
        reasoning = { enabled: true, effort };
    }

    if (typeof body.n === "number" && body.n !== 1) {
        noteParam(ignored, "n");
    }

    const stop =
        typeof body.stop === "string"
            ? [body.stop]
            : Array.isArray(body.stop)
              ? body.stop.filter(
                    (s: unknown): s is string => typeof s === "string"
                )
              : undefined;

    return {
        model: asString(body.model) ?? "",
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        toolChoice: parseToolChoice(body.tool_choice),
        parallelToolCalls:
            typeof body.parallel_tool_calls === "boolean"
                ? body.parallel_tool_calls
                : undefined,
        maxTokens:
            asNumber(body.max_completion_tokens) ?? asNumber(body.max_tokens),
        temperature: asNumber(body.temperature),
        topP: asNumber(body.top_p),
        topK: asNumber(body.top_k),
        stop,
        seed: asNumber(body.seed),
        frequencyPenalty: asNumber(body.frequency_penalty),
        presencePenalty: asNumber(body.presence_penalty),
        responseFormat,
        reasoning,
        stream: body.stream === true,
        streamIncludeUsage:
            isRecord(body.stream_options) &&
            body.stream_options.include_usage === true,
        user: asString(body.user),
        ignoredParams: ignored
    };
}

// ---------------------------------------------------------------------------
// Rendering (provider side)

function renderUserParts(
    blocks: Array<IrTextBlock | IrImageBlock | IrDocumentBlock>
): string | Record<string, unknown>[] {
    if (blocks.every((b) => b.type === "text")) {
        return blocks.map((b) => (b as IrTextBlock).text).join("\n");
    }
    return blocks.map((b) => {
        switch (b.type) {
            case "text":
                return { type: "text", text: b.text };
            case "image":
                return {
                    type: "image_url",
                    image_url: { url: imageSourceToUrl(b.source) }
                };
            case "document":
                return {
                    type: "file",
                    file: {
                        file_data: imageSourceToUrl(b.source),
                        ...(b.filename ? { filename: b.filename } : {})
                    }
                };
        }
    });
}

function toolResultText(block: IrToolResultBlock): string {
    const text = block.content
        .map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
        .join("\n");
    return block.isError ? `Error: ${text}` : text;
}

function renderMessages(ir: IrRequest): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    if (ir.system.length > 0) {
        out.push({
            role: "system",
            content: ir.system.map((b) => b.text).join("\n\n")
        });
    }
    for (const message of ir.messages) {
        if (message.role === "user") {
            const results = message.content.filter(
                (b): b is IrToolResultBlock => b.type === "tool_result"
            );
            for (const result of results) {
                out.push({
                    role: "tool",
                    tool_call_id: upstreamToolId(result.toolUseId),
                    content: toolResultText(result)
                });
                // Images returned by a tool can't go in a tool message.
                const media = result.content.filter((c) => c.type !== "text");
                if (media.length > 0) {
                    out.push({ role: "user", content: renderUserParts(media) });
                }
            }
            const rest = message.content.filter(
                (b): b is IrTextBlock | IrImageBlock | IrDocumentBlock =>
                    b.type === "text" ||
                    b.type === "image" ||
                    b.type === "document"
            );
            if (rest.length > 0) {
                out.push({ role: "user", content: renderUserParts(rest) });
            }
        } else {
            const text = message.content
                .filter((b): b is IrTextBlock => b.type === "text")
                .map((b) => b.text)
                .join("");
            const calls = message.content
                .filter((b): b is IrToolUseBlock => b.type === "tool_use")
                .map((b) => ({
                    id: upstreamToolId(b.id),
                    type: "function",
                    function: {
                        name: b.name,
                        arguments: stringifyToolArguments(b.input)
                    }
                }));
            if (!text && calls.length === 0) continue;
            out.push({
                role: "assistant",
                content: text || null,
                ...(calls.length > 0 ? { tool_calls: calls } : {})
            });
        }
    }
    return out;
}

function renderToolChoice(choice: IrToolChoice | undefined): unknown {
    switch (choice?.type) {
        case "auto":
            return "auto";
        case "none":
            return "none";
        case "required":
            return "required";
        case "tool":
            return { type: "function", function: { name: choice.name } };
        default:
            return undefined;
    }
}

// Models that accept `reasoning_effort`. Others reject the parameter.

export function renderOpenAiChatBody(
    ir: IrRequest,
    upstreamModel: string,
    opts: {
        useMaxCompletionTokens: boolean;
        // Whether the model takes reasoning_effort; defaults to a guess
        // from the model id.
        reasoningSupported?: boolean;
    },
    dropped: string[]
): Record<string, unknown> {
    const body: Record<string, unknown> = {
        model: upstreamModel,
        messages: renderMessages(ir)
    };
    if (ir.tools && ir.tools.length > 0) {
        body.tools = ir.tools.map((t) => ({
            type: "function",
            function: {
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                parameters: t.inputSchema
            }
        }));
        const choice = renderToolChoice(ir.toolChoice);
        if (choice !== undefined) body.tool_choice = choice;
        if (ir.parallelToolCalls !== undefined) {
            body.parallel_tool_calls = ir.parallelToolCalls;
        }
    }
    if (ir.maxTokens !== undefined) {
        body[
            opts.useMaxCompletionTokens ? "max_completion_tokens" : "max_tokens"
        ] = ir.maxTokens;
    }
    if (ir.temperature !== undefined) body.temperature = ir.temperature;
    if (ir.topP !== undefined) body.top_p = ir.topP;
    if (ir.topK !== undefined) noteParam(dropped, "top_k");
    if (ir.stop && ir.stop.length > 0) body.stop = ir.stop.slice(0, 4);
    if (ir.seed !== undefined) body.seed = ir.seed;
    if (ir.frequencyPenalty !== undefined)
        body.frequency_penalty = ir.frequencyPenalty;
    if (ir.presencePenalty !== undefined)
        body.presence_penalty = ir.presencePenalty;
    if (ir.responseFormat?.type === "json_object") {
        body.response_format = { type: "json_object" };
    } else if (ir.responseFormat?.type === "json_schema") {
        body.response_format = {
            type: "json_schema",
            json_schema: {
                name: ir.responseFormat.name.replace(/[^a-zA-Z0-9_-]/g, "_"),
                ...(ir.responseFormat.description
                    ? { description: ir.responseFormat.description }
                    : {}),
                schema: ir.responseFormat.schema,
                ...(ir.responseFormat.strict !== undefined
                    ? { strict: ir.responseFormat.strict }
                    : {})
            }
        };
    }
    if (ir.reasoning?.enabled) {
        if (
            opts.reasoningSupported ??
            looksLikeOpenAiReasoningModel(upstreamModel)
        ) {
            body.reasoning_effort = openAiReasoningEffort(
                upstreamModel,
                effortUpToHigh(
                    ir.reasoning.effort ??
                        budgetToEffort(ir.reasoning.budgetTokens)
                )
            );
        } else {
            noteParam(dropped, "reasoning");
        }
    }
    if (ir.user) body.user = ir.user;
    if (ir.stream) {
        body.stream = true;
        // Always ask for usage so cost tracking works; the client only sees
        // the usage chunk if it asked for it.
        body.stream_options = { include_usage: true };
    }
    return body;
}

export const openAiChatUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const body = renderOpenAiChatBody(
            ir,
            ctx.upstreamModel,
            {
                useMaxCompletionTokens:
                    ctx.providerType === "openai" ||
                    ctx.providerType === "microsoftFoundry",
                reasoningSupported: supportsReasoning(
                    ctx,
                    looksLikeOpenAiReasoningModel
                )
            },
            dropped
        );
        return { path: "/v1/chat/completions", body, headers: {}, dropped };
    },
    parseResponse: parseOpenAiChatResponse,
    createStreamDecoder: createOpenAiChatStreamDecoder
};

// ---------------------------------------------------------------------------
// Responses

function mapFinishReason(reason: unknown): IrStopReason {
    switch (reason) {
        case "length":
            return "max_tokens";
        case "tool_calls":
        case "function_call":
            return "tool_use";
        case "content_filter":
            return "content_filter";
        default:
            return "end_turn";
    }
}

function parseUsage(usage: unknown): Partial<IrUsage> {
    if (!isRecord(usage)) return {};
    const prompt = asNumber(usage.prompt_tokens) ?? 0;
    const completion = asNumber(usage.completion_tokens) ?? 0;
    const cached = isRecord(usage.prompt_tokens_details)
        ? (asNumber(usage.prompt_tokens_details.cached_tokens) ?? 0)
        : 0;
    const reasoning = isRecord(usage.completion_tokens_details)
        ? (asNumber(usage.completion_tokens_details.reasoning_tokens) ?? 0)
        : 0;
    return {
        inputTokens: Math.max(0, prompt - cached),
        outputTokens: completion,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
        reasoningTokens: reasoning
    };
}

export function parseOpenAiChatResponse(body: any): IrResponse {
    if (!isRecord(body)) {
        throw new Error("Provider response is not a JSON object");
    }
    const choice =
        Array.isArray(body.choices) && isRecord(body.choices[0])
            ? body.choices[0]
            : {};
    const message = isRecord(choice.message) ? choice.message : {};
    const content: IrBlock[] = [];
    const reasoning =
        asString(message.reasoning_content) ?? asString(message.reasoning);
    if (reasoning) content.push({ type: "thinking", text: reasoning });
    const text =
        typeof message.content === "string"
            ? message.content
            : Array.isArray(message.content)
              ? message.content
                    .map((p: any) =>
                        typeof p?.text === "string" ? p.text : ""
                    )
                    .join("")
              : "";
    if (text) content.push({ type: "text", text });
    let stopReason = mapFinishReason(choice.finish_reason);
    if (typeof message.refusal === "string" && message.refusal) {
        content.push({ type: "text", text: message.refusal });
        stopReason = "refusal";
    }
    if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
            if (!isRecord(call)) continue;
            const fn = isRecord(call.function) ? call.function : {};
            content.push({
                type: "tool_use",
                id: asString(call.id) ?? randomId("call_"),
                name: asString(fn.name) ?? "tool",
                input: parseToolArguments(fn.arguments)
            });
        }
    }
    if (
        content.some((b) => b.type === "tool_use") &&
        stopReason === "end_turn"
    ) {
        stopReason = "tool_use";
    }
    return {
        id: asString(body.id) ?? randomId("chatcmpl-"),
        model: asString(body.model) ?? "",
        content,
        stopReason,
        stopSequence: null,
        usage: { ...emptyIrUsage(), ...parseUsage(body.usage) }
    };
}

export function createOpenAiChatStreamDecoder(): StreamDecoder {
    const parser = new SseParser();
    let started = false;
    let nextIndex = 0;
    let textIndex: number | null = null;
    let thinkingIndex: number | null = null;
    // OpenAI tool_calls[].index -> our block index
    const toolIndices = new Map<number, number>();
    let finished = false;

    const closeText = (out: IrStreamEvent[]) => {
        if (textIndex !== null) {
            out.push({ type: "block_stop", index: textIndex });
            textIndex = null;
        }
    };
    const closeThinking = (out: IrStreamEvent[]) => {
        if (thinkingIndex !== null) {
            out.push({ type: "block_stop", index: thinkingIndex });
            thinkingIndex = null;
        }
    };
    const closeTools = (out: IrStreamEvent[]) => {
        for (const index of toolIndices.values()) {
            out.push({ type: "block_stop", index });
        }
        toolIndices.clear();
    };

    const handle = (messages: { data: string }[]) => {
        const out: IrStreamEvent[] = [];
        for (const m of messages) {
            if (m.data === "[DONE]") {
                out.push({ type: "end" });
                continue;
            }
            let chunk: any;
            try {
                chunk = JSON.parse(m.data);
            } catch {
                continue;
            }
            if (!isRecord(chunk)) continue;
            if (isRecord(chunk.error)) {
                out.push({
                    type: "error",
                    message: asString(chunk.error.message) ?? "Provider error"
                });
                continue;
            }
            if (!started) {
                started = true;
                out.push({
                    type: "start",
                    id: asString(chunk.id),
                    model: asString(chunk.model)
                });
            }
            const choice =
                Array.isArray(chunk.choices) && isRecord(chunk.choices[0])
                    ? chunk.choices[0]
                    : null;
            const delta = choice && isRecord(choice.delta) ? choice.delta : {};

            const reasoning =
                asString(delta.reasoning_content) ?? asString(delta.reasoning);
            if (reasoning) {
                closeText(out);
                if (thinkingIndex === null) {
                    thinkingIndex = nextIndex++;
                    out.push({
                        type: "block_start",
                        index: thinkingIndex,
                        block: { type: "thinking" }
                    });
                }
                out.push({
                    type: "block_delta",
                    index: thinkingIndex,
                    delta: { type: "thinking", text: reasoning }
                });
            }

            const text =
                asString(delta.content) ?? asString(delta.refusal) ?? "";
            if (text) {
                closeThinking(out);
                if (textIndex === null) {
                    textIndex = nextIndex++;
                    out.push({
                        type: "block_start",
                        index: textIndex,
                        block: { type: "text" }
                    });
                }
                out.push({
                    type: "block_delta",
                    index: textIndex,
                    delta: { type: "text", text }
                });
            }

            if (Array.isArray(delta.tool_calls)) {
                closeThinking(out);
                closeText(out);
                for (const call of delta.tool_calls) {
                    if (!isRecord(call)) continue;
                    const key = asNumber(call.index) ?? 0;
                    const fn = isRecord(call.function) ? call.function : {};
                    let index = toolIndices.get(key);
                    if (index === undefined) {
                        index = nextIndex++;
                        toolIndices.set(key, index);
                        out.push({
                            type: "block_start",
                            index,
                            block: {
                                type: "tool_use",
                                id: asString(call.id) ?? randomId("call_"),
                                name: asString(fn.name) ?? "tool"
                            }
                        });
                    }
                    const args = asString(fn.arguments);
                    if (args) {
                        out.push({
                            type: "block_delta",
                            index,
                            delta: { type: "tool_input", partialJson: args }
                        });
                    }
                }
            }

            if (choice && choice.finish_reason != null && !finished) {
                finished = true;
                closeThinking(out);
                closeText(out);
                closeTools(out);
                out.push({
                    type: "finish",
                    stopReason: mapFinishReason(choice.finish_reason)
                });
            }
            if (isRecord(chunk.usage)) {
                out.push({ type: "usage", usage: parseUsage(chunk.usage) });
            }
        }
        return out;
    };
    return {
        push: (chunk) => handle(parser.push(chunk)),
        end: () => handle(parser.end())
    };
}

// ---------------------------------------------------------------------------
// Client adapter

function renderFinishReason(reason: IrStopReason): string {
    switch (reason) {
        case "max_tokens":
            return "length";
        case "tool_use":
            return "tool_calls";
        case "content_filter":
        case "refusal":
            return "content_filter";
        default:
            return "stop";
    }
}

function renderUsage(usage: IrUsage): Record<string, unknown> {
    const prompt =
        usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    return {
        prompt_tokens: prompt,
        completion_tokens: usage.outputTokens,
        total_tokens: prompt + usage.outputTokens,
        prompt_tokens_details: { cached_tokens: usage.cacheReadTokens },
        completion_tokens_details: { reasoning_tokens: usage.reasoningTokens }
    };
}

function createOpenAiChatStreamEncoder(ctx: ResponseContext): StreamEncoder {
    const id = randomId("chatcmpl-");
    const created = nowSeconds();
    // our block index -> OpenAI tool_calls[].index
    const toolIndex = new Map<number, number>();
    let nextTool = 0;
    let finishUsage: IrUsage | null = null;

    const chunk = (
        delta: Record<string, unknown>,
        finish: string | null = null
    ) =>
        sseFrame({
            id,
            object: "chat.completion.chunk",
            created,
            model: ctx.requestedModel,
            choices: [
                { index: 0, delta, logprobs: null, finish_reason: finish }
            ]
        });

    return {
        contentType: "text/event-stream",
        encode(event) {
            switch (event.type) {
                case "start":
                    return chunk({ role: "assistant", content: "" });
                case "block_start":
                    if (event.block.type === "tool_use") {
                        const n = nextTool++;
                        toolIndex.set(event.index, n);
                        return chunk({
                            tool_calls: [
                                {
                                    index: n,
                                    id: event.block.id,
                                    type: "function",
                                    function: {
                                        name: event.block.name,
                                        arguments: ""
                                    }
                                }
                            ]
                        });
                    }
                    return "";
                case "block_delta":
                    switch (event.delta.type) {
                        case "text":
                            return chunk({ content: event.delta.text });
                        case "thinking":
                            return chunk({
                                reasoning_content: event.delta.text
                            });
                        case "tool_input":
                            return chunk({
                                tool_calls: [
                                    {
                                        index: toolIndex.get(event.index) ?? 0,
                                        function: {
                                            arguments: event.delta.partialJson
                                        }
                                    }
                                ]
                            });
                        default:
                            return "";
                    }
                case "finish": {
                    finishUsage = { ...emptyIrUsage(), ...event.usage };
                    return chunk({}, renderFinishReason(event.stopReason));
                }
                case "end": {
                    let out = "";
                    if (ctx.includeUsage && finishUsage) {
                        out += sseFrame({
                            id,
                            object: "chat.completion.chunk",
                            created,
                            model: ctx.requestedModel,
                            choices: [],
                            usage: renderUsage(finishUsage)
                        });
                    }
                    return out + "data: [DONE]\n\n";
                }
                case "error":
                    return sseFrame({
                        error: {
                            message: event.message,
                            type: "api_error",
                            param: null,
                            code: null
                        }
                    });
                default:
                    return "";
            }
        }
    };
}

export const openAiChatClient: ClientAdapter = {
    parseRequest: ({ body }) => parseOpenAiChatRequest(body),
    renderResponse(response, ctx) {
        const text = response.content
            .filter((b): b is IrTextBlock => b.type === "text")
            .map((b) => b.text)
            .join("");
        const reasoning = response.content
            .filter((b) => b.type === "thinking")
            .map((b) => (b as { text: string }).text)
            .join("");
        const calls = response.content
            .filter((b): b is IrToolUseBlock => b.type === "tool_use")
            .map((b) => ({
                id: b.id,
                type: "function",
                function: {
                    name: b.name,
                    arguments: stringifyToolArguments(b.input)
                }
            }));
        return {
            id: randomId("chatcmpl-"),
            object: "chat.completion",
            created: nowSeconds(),
            model: ctx.requestedModel,
            choices: [
                {
                    index: 0,
                    message: {
                        role: "assistant",
                        content: text || (calls.length > 0 ? null : ""),
                        refusal: null,
                        ...(reasoning ? { reasoning_content: reasoning } : {}),
                        ...(calls.length > 0 ? { tool_calls: calls } : {})
                    },
                    logprobs: null,
                    finish_reason: renderFinishReason(response.stopReason)
                }
            ],
            usage: renderUsage(response.usage)
        };
    },
    createStreamEncoder: createOpenAiChatStreamEncoder
};

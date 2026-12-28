import type {
    IrBlock,
    IrDocumentBlock,
    IrImageBlock,
    IrImageSource,
    IrMessage,
    IrReasoning,
    IrRequest,
    IrResponse,
    IrStopReason,
    IrStreamEvent,
    IrTextBlock,
    IrTool,
    IrToolChoice,
    IrUsage
} from "@server/lib/aiTranslation/ir";
import { emptyIrUsage } from "@server/lib/aiTranslation/ir";
import type { IrCache } from "@server/lib/aiTranslation/ir";
import { planClaudeThinking } from "@server/lib/aiTranslation/claudeThinking";
import { claudeSupportsBedrockCacheTtl } from "@server/lib/aiTranslation/modelFamily";
import {
    EventStreamDecoder,
    encodeEventStreamEvent,
    encodeEventStreamMessage,
    eventStreamError
} from "@server/lib/aiTranslation/awsEventStream";
import {
    TranslationError,
    type ClientAdapter,
    type RenderRequestContext,
    type RenderedRequest,
    type ResponseContext,
    type StreamDecoder,
    type StreamEncoder,
    type UpstreamAdapter
} from "@server/lib/aiTranslation/types";
import {
    asNumber,
    asString,
    effortToBudget,
    isRecord,
    noteParam,
    noteUnknownKeys,
    parseToolArguments,
    randomId,
    upstreamToolId
} from "@server/lib/aiTranslation/util";

// Amazon Bedrock Converse (`POST /model/{modelId}/converse` and
// `/converse-stream`). One request shape for every Bedrock model; the
// stream is AWS binary event-stream framing with one JSON event per message.

const KNOWN_REQUEST_KEYS = new Set([
    "messages",
    "system",
    "inferenceConfig",
    "toolConfig",
    "additionalModelRequestFields",
    // Accepted and ignored: no effect on what the model is asked.
    "requestMetadata",
    "additionalModelResponseFieldPaths"
]);

// ---------------------------------------------------------------------------
// Formats

const IMAGE_FORMATS: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/jpg": "jpeg",
    "image/gif": "gif",
    "image/webp": "webp"
};

const DOCUMENT_FORMATS: Record<string, string> = {
    "application/pdf": "pdf",
    "text/csv": "csv",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/html": "html",
    "text/plain": "txt",
    "text/markdown": "md"
};

function mediaTypeForDocument(format: string | undefined): string {
    const f = (format ?? "").toLowerCase();
    for (const [mediaType, fmt] of Object.entries(DOCUMENT_FORMATS)) {
        if (fmt === f) return mediaType;
    }
    return "application/octet-stream";
}

function isClaudeModel(model: string): boolean {
    return /anthropic|claude/i.test(model);
}

// ---------------------------------------------------------------------------
// Parsing (client side)

function parseImage(image: unknown, ignored: string[]): IrImageBlock | null {
    if (!isRecord(image)) return null;
    const source = isRecord(image.source) ? image.source : {};
    if (typeof source.bytes !== "string") {
        // s3Location sources can't be fetched by the gateway.
        noteParam(ignored, "image.source");
        return null;
    }
    const format = (asString(image.format) ?? "png").toLowerCase();
    return {
        type: "image",
        source: {
            kind: "base64",
            mediaType: `image/${format === "jpg" ? "jpeg" : format}`,
            data: source.bytes
        }
    };
}

function parseDocument(
    doc: unknown,
    ignored: string[]
): IrDocumentBlock | IrTextBlock | null {
    if (!isRecord(doc)) return null;
    const source = isRecord(doc.source) ? doc.source : {};
    if (typeof source.text === "string") {
        return { type: "text", text: source.text };
    }
    if (typeof source.bytes !== "string") {
        noteParam(ignored, "document.source");
        return null;
    }
    return {
        type: "document",
        source: {
            kind: "base64",
            mediaType: mediaTypeForDocument(asString(doc.format)),
            data: source.bytes
        },
        filename: asString(doc.name)
    };
}

function parseContentBlock(block: unknown, ignored: string[]): IrBlock | null {
    if (!isRecord(block)) return null;
    if (typeof block.text === "string") {
        return { type: "text", text: block.text };
    }
    if ("image" in block) return parseImage(block.image, ignored);
    if ("document" in block) return parseDocument(block.document, ignored);
    if (isRecord(block.toolUse)) {
        const tu = block.toolUse;
        return {
            type: "tool_use",
            id: asString(tu.toolUseId) ?? randomId("tooluse_"),
            name: asString(tu.name) ?? "tool",
            input: parseToolArguments(tu.input)
        };
    }
    if (isRecord(block.toolResult)) {
        const tr = block.toolResult;
        const content: Array<IrTextBlock | IrImageBlock | IrDocumentBlock> = [];
        if (Array.isArray(tr.content)) {
            for (const inner of tr.content) {
                if (!isRecord(inner)) continue;
                if (typeof inner.text === "string") {
                    content.push({ type: "text", text: inner.text });
                } else if ("json" in inner) {
                    content.push({
                        type: "text",
                        text: JSON.stringify(inner.json)
                    });
                } else if ("image" in inner) {
                    const img = parseImage(inner.image, ignored);
                    if (img) content.push(img);
                } else if ("document" in inner) {
                    const doc = parseDocument(inner.document, ignored);
                    if (doc) content.push(doc);
                } else {
                    noteParam(
                        ignored,
                        `toolResult.content.${Object.keys(inner)[0] ?? "unknown"}`
                    );
                }
            }
        }
        return {
            type: "tool_result",
            toolUseId: asString(tr.toolUseId) ?? "",
            content,
            isError: tr.status === "error" ? true : undefined
        };
    }
    if (isRecord(block.reasoningContent)) {
        const rc = block.reasoningContent;
        if (isRecord(rc.reasoningText)) {
            return {
                type: "thinking",
                text: asString(rc.reasoningText.text) ?? "",
                signature: asString(rc.reasoningText.signature) || undefined
            };
        }
        if (typeof rc.redactedContent === "string") {
            return { type: "redacted_thinking", data: rc.redactedContent };
        }
        return null;
    }
    if ("cachePoint" in block) return null;
    // guardContent, video, citationsContent, ...
    noteParam(ignored, `content.${Object.keys(block)[0] ?? "unknown"}`);
    return null;
}

function parseToolChoice(raw: unknown): IrToolChoice | undefined {
    if (!isRecord(raw)) return undefined;
    if (isRecord(raw.auto)) return { type: "auto" };
    if (isRecord(raw.any)) return { type: "required" };
    if (isRecord(raw.tool)) {
        return { type: "tool", name: asString(raw.tool.name) ?? "" };
    }
    return undefined;
}

function parseReasoningConfig(raw: unknown): IrReasoning | undefined {
    if (!isRecord(raw)) return undefined;
    if (raw.type === "disabled") return { enabled: false };
    if (raw.type === "adaptive") return { enabled: true, effort: "medium" };
    if (raw.type !== "enabled") return undefined;
    const effort = asString(raw.maxReasoningEffort) ?? asString(raw.effort);
    return {
        enabled: true,
        budgetTokens: asNumber(raw.budget_tokens) ?? asNumber(raw.budgetTokens),
        effort:
            effort === "low" || effort === "medium" || effort === "high"
                ? effort
                : undefined
    };
}

function parseAdditionalFields(
    raw: unknown,
    ignored: string[]
): { reasoning?: IrReasoning; topK?: number } {
    if (!isRecord(raw)) return {};
    const out: { reasoning?: IrReasoning; topK?: number } = {};
    for (const [key, value] of Object.entries(raw)) {
        switch (key) {
            case "thinking":
            case "reasoning_config":
            case "reasoningConfig": {
                const reasoning = parseReasoningConfig(value);
                if (reasoning) out.reasoning = reasoning;
                else noteParam(ignored, `additionalModelRequestFields.${key}`);
                break;
            }
            case "reasoning_effort": {
                if (value === "none") {
                    out.reasoning = { enabled: false };
                } else if (
                    value === "minimal" ||
                    value === "low" ||
                    value === "medium" ||
                    value === "high"
                ) {
                    out.reasoning = { enabled: true, effort: value };
                } else {
                    noteParam(ignored, `additionalModelRequestFields.${key}`);
                }
                break;
            }
            case "top_k":
            case "topK":
                out.topK = asNumber(value);
                break;
            default:
                if (value !== undefined && value !== null) {
                    noteParam(ignored, `additionalModelRequestFields.${key}`);
                }
        }
    }
    return out;
}

/**
 * Claude with thinking on requires the assistant turn that called the tools
 * being answered to start with its reasoning; history from another format
 * has none, so thinking stays off for such a request.
 */
function toolLoopLacksReasoning(
    messages: { role: string; content: Record<string, unknown>[] }[]
): boolean {
    const last = messages[messages.length - 1];
    if (
        !last ||
        last.role !== "user" ||
        !last.content.some((b) => "toolResult" in b)
    ) {
        return false;
    }
    const previous = messages[messages.length - 2];
    if (!previous || previous.role !== "assistant") return false;
    const first = previous.content[0];
    return !(first && "reasoningContent" in first);
}

function markCached(block: IrBlock | undefined): void {
    if (
        block &&
        block.type !== "thinking" &&
        block.type !== "redacted_thinking"
    ) {
        block.cache = {};
    }
}

export function parseBedrockConverseRequest(
    body: any,
    model: string,
    stream: boolean
): IrRequest {
    if (!isRecord(body)) {
        throw new TranslationError("Request body must be a JSON object");
    }
    if (!Array.isArray(body.messages)) {
        throw new TranslationError("messages: field required");
    }
    const ignored: string[] = [];
    noteUnknownKeys(body, KNOWN_REQUEST_KEYS, ignored);

    const system: IrTextBlock[] = [];
    if (Array.isArray(body.system)) {
        for (const block of body.system) {
            // A cachePoint marks the block before it; guardContent: ignored.
            if (isRecord(block) && "cachePoint" in block) {
                const last = system[system.length - 1];
                if (last) last.cache = {};
            } else if (isRecord(block) && typeof block.text === "string") {
                if (block.text) system.push({ type: "text", text: block.text });
            }
        }
    }

    const messages: IrMessage[] = [];
    for (const m of body.messages) {
        if (!isRecord(m)) continue;
        const role = m.role === "assistant" ? "assistant" : "user";
        const content: IrBlock[] = [];
        if (Array.isArray(m.content)) {
            for (const block of m.content) {
                if (isRecord(block) && "cachePoint" in block) {
                    markCached(content[content.length - 1]);
                    continue;
                }
                const parsed = parseContentBlock(block, ignored);
                if (parsed) content.push(parsed);
            }
        }
        messages.push({ role, content });
    }

    const tools: IrTool[] = [];
    let toolChoice: IrToolChoice | undefined;
    if (isRecord(body.toolConfig)) {
        if (Array.isArray(body.toolConfig.tools)) {
            for (const t of body.toolConfig.tools) {
                if (!isRecord(t)) continue;
                if (isRecord(t.toolSpec)) {
                    const spec = t.toolSpec;
                    const schema = isRecord(spec.inputSchema)
                        ? spec.inputSchema.json
                        : undefined;
                    tools.push({
                        name: asString(spec.name) ?? "tool",
                        description: asString(spec.description),
                        inputSchema: isRecord(schema)
                            ? schema
                            : { type: "object", properties: {} }
                    });
                } else if ("cachePoint" in t) {
                    const last = tools[tools.length - 1];
                    if (last) last.cache = {};
                } else {
                    noteParam(
                        ignored,
                        `toolConfig.tools.${Object.keys(t)[0] ?? "unknown"}`
                    );
                }
            }
        }
        toolChoice = parseToolChoice(body.toolConfig.toolChoice);
    }

    const inference = isRecord(body.inferenceConfig)
        ? body.inferenceConfig
        : {};
    const additional = parseAdditionalFields(
        body.additionalModelRequestFields,
        ignored
    );

    return {
        model,
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        toolChoice,
        maxTokens: asNumber(inference.maxTokens),
        temperature: asNumber(inference.temperature),
        topP: asNumber(inference.topP),
        topK: additional.topK,
        stop: Array.isArray(inference.stopSequences)
            ? inference.stopSequences.filter(
                  (s: unknown): s is string => typeof s === "string"
              )
            : undefined,
        reasoning: additional.reasoning,
        stream,
        ignoredParams: ignored
    };
}

// ---------------------------------------------------------------------------
// Rendering (provider side)

function sanitizeToolId(id: string): string {
    return id ? upstreamToolId(id) : randomId("tooluse_");
}

// Document names: alphanumerics, single spaces, hyphens, parentheses and
// square brackets only.
function sanitizeDocumentName(name: string | undefined, n: number): string {
    const cleaned = (name ?? "")
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/[^a-zA-Z0-9\s\-()[\]]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return cleaned || `document ${n}`;
}

type RenderState = {
    dropped: string[];
    documentCount: number;
    // Whether the model takes cachePoint blocks (Claude and Nova).
    caching: boolean;
    // Whether cachePoint blocks may carry a ttl.
    cacheTtl: boolean;
};

/** A cachePoint block; `ttl` only where the model takes one (Claude 4.5+). */
function cachePoint(
    cache: IrCache | undefined,
    state: Pick<RenderState, "cacheTtl">
): Record<string, unknown> {
    return {
        cachePoint: {
            type: "default",
            ...(state.cacheTtl && cache?.ttl ? { ttl: cache.ttl } : {})
        }
    };
}

/** Models whose Converse requests accept cachePoint blocks. */
function supportsCachePoints(model: string): boolean {
    return /anthropic|claude|nova/i.test(model);
}

function renderImage(
    source: IrImageSource,
    state: RenderState
): Record<string, unknown> | null {
    if (source.kind !== "base64") {
        noteParam(state.dropped, "image_url");
        return null;
    }
    const format = IMAGE_FORMATS[source.mediaType.toLowerCase()];
    if (!format) {
        noteParam(state.dropped, `image.${source.mediaType}`);
        return null;
    }
    return { image: { format, source: { bytes: source.data } } };
}

function renderDocument(
    block: IrDocumentBlock,
    state: RenderState
): Record<string, unknown> | null {
    if (block.source.kind !== "base64") {
        noteParam(state.dropped, "document_url");
        return null;
    }
    const format = DOCUMENT_FORMATS[block.source.mediaType.toLowerCase()];
    if (!format) {
        noteParam(state.dropped, `document.${block.source.mediaType}`);
        return null;
    }
    state.documentCount++;
    return {
        document: {
            format,
            name: sanitizeDocumentName(block.filename, state.documentCount),
            source: { bytes: block.source.data }
        }
    };
}

function renderBlock(
    block: IrBlock,
    role: "user" | "assistant",
    state: RenderState
): Record<string, unknown> | null {
    switch (block.type) {
        case "text":
            // Bedrock rejects blank text blocks.
            return block.text ? { text: block.text } : null;
        case "image":
            return renderImage(block.source, state);
        case "document":
            return renderDocument(block, state);
        case "tool_use":
            return {
                toolUse: {
                    toolUseId: sanitizeToolId(block.id),
                    name: block.name,
                    input: block.input
                }
            };
        case "tool_result": {
            const content = block.content
                .map((c) => {
                    switch (c.type) {
                        case "text":
                            return c.text ? { text: c.text } : null;
                        case "image":
                            return renderImage(c.source, state);
                        case "document":
                            return renderDocument(c, state);
                    }
                })
                .filter((c): c is Record<string, unknown> => c != null);
            return {
                toolResult: {
                    toolUseId: sanitizeToolId(block.toolUseId),
                    // Bedrock rejects empty content and blank text.
                    content: content.length > 0 ? content : [{ text: "." }],
                    ...(block.isError ? { status: "error" } : {})
                }
            };
        }
        case "thinking":
            // Claude rejects reasoning it didn't sign; unsigned reasoning
            // (from another provider) is dropped from the history.
            if (role !== "assistant" || !block.signature) return null;
            return {
                reasoningContent: {
                    reasoningText: {
                        text: block.text,
                        signature: block.signature
                    }
                }
            };
        case "redacted_thinking":
            return role === "assistant"
                ? { reasoningContent: { redactedContent: block.data } }
                : null;
    }
}

function toolResultsFirst(
    content: Record<string, unknown>[]
): Record<string, unknown>[] {
    return [
        ...content.filter((b) => "toolResult" in b),
        ...content.filter((b) => !("toolResult" in b))
    ];
}

function renderMessages(
    messages: IrMessage[],
    state: RenderState
): { role: string; content: Record<string, unknown>[] }[] {
    const out: { role: string; content: Record<string, unknown>[] }[] = [];
    for (const message of messages) {
        const content = message.content
            .map((b) => renderBlock(b, message.role, state))
            .filter((b): b is Record<string, unknown> => b != null);
        if (content.length === 0) continue;
        // A cache breakpoint inside the message caches through its end.
        const cached = message.content.find(
            (b) =>
                b.type !== "thinking" &&
                b.type !== "redacted_thinking" &&
                b.cache
        );
        if (
            state.caching &&
            cached &&
            cached.type !== "thinking" &&
            cached.type !== "redacted_thinking"
        ) {
            content.push(cachePoint(cached.cache, state));
        }
        const last = out[out.length - 1];
        // Converse requires strictly alternating roles.
        if (last && last.role === message.role) {
            last.content.push(...content);
        } else {
            out.push({ role: message.role, content });
        }
    }
    for (const m of out) {
        if (m.role === "user") m.content = toolResultsFirst(m.content);
    }
    // The conversation must start with a user message.
    if (out.length > 0 && out[0].role !== "user") {
        out.unshift({ role: "user", content: [{ text: "." }] });
    }
    return out;
}

function renderToolChoice(
    choice: IrToolChoice | undefined
): Record<string, unknown> | undefined {
    switch (choice?.type) {
        case "auto":
            return { auto: {} };
        case "required":
            return { any: {} };
        case "tool":
            return { tool: { name: choice.name } };
        default:
            return undefined;
    }
}

function renderToolSpec(tool: IrTool): Record<string, unknown> {
    return {
        toolSpec: {
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: { json: tool.inputSchema }
        }
    };
}

/** Tool names used by toolUse blocks in the rendered history. */
function historyToolNames(messages: { content: Record<string, unknown>[] }[]): {
    names: string[];
    hasToolBlocks: boolean;
} {
    const names: string[] = [];
    let hasToolBlocks = false;
    for (const m of messages) {
        for (const b of m.content) {
            if (isRecord(b.toolUse)) {
                hasToolBlocks = true;
                const name = asString(b.toolUse.name);
                if (name && !names.includes(name)) names.push(name);
            } else if ("toolResult" in b) {
                hasToolBlocks = true;
            }
        }
    }
    return { names, hasToolBlocks };
}

function renderTools(
    tools: IrTool[],
    state: Pick<RenderState, "caching" | "cacheTtl">
): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const tool of tools) {
        out.push(renderToolSpec(tool));
        if (state.caching && tool.cache)
            out.push(cachePoint(tool.cache, state));
    }
    return out;
}

function renderToolConfig(
    ir: IrRequest,
    messages: { content: Record<string, unknown>[] }[],
    state: Pick<RenderState, "caching" | "cacheTtl">
): Record<string, unknown> | undefined {
    const { names, hasToolBlocks } = historyToolNames(messages);
    const irTools = ir.tools ?? [];
    const none = ir.toolChoice?.type === "none";
    if (irTools.length > 0 && !none) {
        const choice = renderToolChoice(ir.toolChoice);
        return {
            tools: renderTools(irTools, state),
            ...(choice ? { toolChoice: choice } : {})
        };
    }
    // Converse rejects toolUse/toolResult history without a toolConfig, and
    // has no "none" choice: send the tools without a choice.
    if (!hasToolBlocks) return undefined;
    if (irTools.length > 0) return { tools: renderTools(irTools, state) };
    const synthesized = names.length > 0 ? names : ["tool"];
    return {
        tools: synthesized.map((name) =>
            renderToolSpec({ name, inputSchema: { type: "object" } })
        )
    };
}

export function renderBedrockConverseBody(
    ir: IrRequest,
    ctx: RenderRequestContext,
    dropped: string[]
): Record<string, unknown> {
    const caching = supportsCachePoints(ctx.upstreamModel);
    const state: RenderState = {
        dropped,
        documentCount: 0,
        caching,
        cacheTtl: claudeSupportsBedrockCacheTtl(ctx.upstreamModel)
    };
    const claude = isClaudeModel(ctx.upstreamModel);
    const body: Record<string, unknown> = {};

    const messages = renderMessages(ir.messages, state);
    body.messages = messages;
    if (ir.system.length > 0) {
        const system: Record<string, unknown>[] = [];
        for (const b of ir.system) {
            if (!b.text) continue;
            system.push({ text: b.text });
            if (caching && b.cache) system.push(cachePoint(b.cache, state));
        }
        body.system = system;
    }

    const additional: Record<string, unknown> = {};
    const inference: Record<string, unknown> = {};

    // Converse doesn't require maxTokens: without one Bedrock uses the
    // model's own default, so it's only filled in when thinking needs room.
    let maxTokens = ir.maxTokens;
    let thinking: Record<string, unknown> | undefined;
    const forcedTool =
        ir.toolChoice?.type === "tool" || ir.toolChoice?.type === "required";
    if (ir.reasoning?.enabled) {
        if (!claude) {
            noteParam(dropped, "reasoning");
        } else if (!forcedTool && !toolLoopLacksReasoning(messages)) {
            // Same rules as Claude on the Messages API; the Anthropic-only
            // fields go in additionalModelRequestFields.
            const plan = planClaudeThinking({
                model: ctx.upstreamModel,
                reasoning: ir.reasoning,
                maxTokens: ir.maxTokens,
                defaultMaxTokens: ctx.defaultMaxTokens
            });
            thinking = plan.thinking;
            // Leave room for thinking when the client set no limit.
            maxTokens = plan.maxTokens ?? ctx.defaultMaxTokens;
            if (plan.effort) additional.output_config = { effort: plan.effort };
            if (plan.betas.length > 0) additional.anthropic_beta = plan.betas;
        }
    }
    if (maxTokens !== undefined) inference.maxTokens = maxTokens;
    if (thinking) additional.thinking = thinking;

    // Claude's extended thinking requires the default temperature and no
    // top_k.
    if (!thinking) {
        if (ir.temperature !== undefined) {
            inference.temperature = claude
                ? Math.min(1, Math.max(0, ir.temperature))
                : ir.temperature;
        }
        if (ir.topP !== undefined) inference.topP = ir.topP;
        if (ir.topK !== undefined) {
            if (claude) additional.top_k = ir.topK;
            else noteParam(dropped, "top_k");
        }
    } else if (ir.topP !== undefined && ir.topP >= 0.95) {
        inference.topP = ir.topP;
    }
    if (ir.stop && ir.stop.length > 0) inference.stopSequences = ir.stop;
    if (Object.keys(inference).length > 0) body.inferenceConfig = inference;

    const toolConfig = renderToolConfig(ir, messages, state);
    if (toolConfig) body.toolConfig = toolConfig;
    if (Object.keys(additional).length > 0) {
        body.additionalModelRequestFields = additional;
    }

    if (ir.parallelToolCalls === false && toolConfig) {
        noteParam(dropped, "parallel_tool_calls");
    }
    if (ir.seed !== undefined) noteParam(dropped, "seed");
    if (ir.frequencyPenalty !== undefined)
        noteParam(dropped, "frequency_penalty");
    if (ir.presencePenalty !== undefined)
        noteParam(dropped, "presence_penalty");
    // json_schema is emulated with a forced tool before rendering; plain
    // JSON mode has no equivalent.
    if (ir.responseFormat?.type === "json_object") {
        noteParam(dropped, "response_format");
    }
    return body;
}

export const bedrockConverseUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const body = renderBedrockConverseBody(ir, ctx, dropped);
        const model = encodeURIComponent(ctx.upstreamModel);
        return {
            path: `/model/${model}/${ir.stream ? "converse-stream" : "converse"}`,
            body,
            headers: {},
            dropped
        };
    },
    parseResponse: parseBedrockConverseResponse,
    createStreamDecoder: () => createBedrockConverseDecoder()
};

// ---------------------------------------------------------------------------
// Responses

function mapStopReason(reason: unknown): IrStopReason {
    switch (reason) {
        case "max_tokens":
        case "model_context_window_exceeded":
            return "max_tokens";
        case "tool_use":
            return "tool_use";
        case "stop_sequence":
            return "stop_sequence";
        case "guardrail_intervened":
        case "content_filtered":
            return "content_filter";
        default:
            return "end_turn";
    }
}

function renderStopReason(reason: IrStopReason): string {
    switch (reason) {
        case "max_tokens":
        case "tool_use":
        case "stop_sequence":
            return reason;
        case "content_filter":
        case "refusal":
            return "content_filtered";
        default:
            return "end_turn";
    }
}

function parseUsage(usage: unknown): Partial<IrUsage> {
    if (!isRecord(usage)) return {};
    const out: Partial<IrUsage> = {};
    // With prompt caching, `inputTokens` already excludes the cache counters.
    const input = asNumber(usage.inputTokens);
    const output = asNumber(usage.outputTokens);
    const cacheRead = asNumber(usage.cacheReadInputTokens);
    const cacheWrite = asNumber(usage.cacheWriteInputTokens);
    if (input !== undefined) out.inputTokens = input;
    if (output !== undefined) out.outputTokens = output;
    if (cacheRead !== undefined) out.cacheReadTokens = cacheRead;
    if (cacheWrite !== undefined) out.cacheWriteTokens = cacheWrite;
    return out;
}

function renderUsage(usage: IrUsage): Record<string, number> {
    return {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens:
            usage.inputTokens +
            usage.outputTokens +
            usage.cacheReadTokens +
            usage.cacheWriteTokens,
        cacheReadInputTokens: usage.cacheReadTokens,
        cacheWriteInputTokens: usage.cacheWriteTokens
    };
}

export function parseBedrockConverseResponse(body: any): IrResponse {
    if (!isRecord(body)) {
        throw new Error("Provider response is not a JSON object");
    }
    const ignored: string[] = [];
    const output = isRecord(body.output) ? body.output : {};
    const message = isRecord(output.message) ? output.message : {};
    const content: IrBlock[] = [];
    if (Array.isArray(message.content)) {
        for (const block of message.content) {
            const parsed = parseContentBlock(block, ignored);
            if (parsed && parsed.type !== "tool_result") content.push(parsed);
        }
    }
    const extra = isRecord(body.additionalModelResponseFields)
        ? body.additionalModelResponseFields
        : {};
    return {
        id: randomId("msg_"),
        model: "",
        content,
        stopReason: mapStopReason(body.stopReason),
        stopSequence: asString(extra.stop_sequence) ?? null,
        usage: { ...emptyIrUsage(), ...parseUsage(body.usage) }
    };
}

function renderResponseBlock(block: IrBlock): Record<string, unknown> | null {
    switch (block.type) {
        case "text":
            return { text: block.text };
        case "tool_use":
            return {
                toolUse: {
                    toolUseId: sanitizeToolId(block.id),
                    name: block.name,
                    input: block.input
                }
            };
        case "thinking":
            return {
                reasoningContent: {
                    reasoningText: {
                        text: block.text,
                        ...(block.signature
                            ? { signature: block.signature }
                            : {})
                    }
                }
            };
        case "redacted_thinking":
            return { reasoningContent: { redactedContent: block.data } };
        default:
            return null;
    }
}

// ---------------------------------------------------------------------------
// Stream decoding (provider side)

const STREAM_EVENTS = [
    "messageStart",
    "contentBlockStart",
    "contentBlockDelta",
    "contentBlockStop",
    "messageStop",
    "metadata"
];

type OpenBlock = "text" | "thinking" | "redacted_thinking" | "tool_use";

export function createBedrockConverseDecoder(): StreamDecoder {
    const decoder = new EventStreamDecoder();
    const open = new Map<number, OpenBlock>();
    let finished = false;
    let ended = false;
    let failed = false;

    const openBlock = (
        index: number,
        kind: OpenBlock,
        out: IrStreamEvent[],
        data?: string
    ) => {
        if (open.has(index)) return;
        open.set(index, kind);
        if (kind === "redacted_thinking") {
            out.push({
                type: "block_start",
                index,
                block: { type: "redacted_thinking", data: data ?? "" }
            });
        } else if (kind === "text" || kind === "thinking") {
            out.push({ type: "block_start", index, block: { type: kind } });
        }
    };

    const handleEvent = (
        eventType: string,
        event: Record<string, unknown>,
        out: IrStreamEvent[]
    ) => {
        const index = asNumber(event.contentBlockIndex) ?? 0;
        switch (eventType) {
            case "messageStart":
                out.push({ type: "start" });
                break;
            case "contentBlockStart": {
                const start = isRecord(event.start) ? event.start : {};
                if (isRecord(start.toolUse)) {
                    open.set(index, "tool_use");
                    out.push({
                        type: "block_start",
                        index,
                        block: {
                            type: "tool_use",
                            id:
                                asString(start.toolUse.toolUseId) ??
                                randomId("tooluse_"),
                            name: asString(start.toolUse.name) ?? "tool"
                        }
                    });
                }
                break;
            }
            case "contentBlockDelta": {
                const delta = isRecord(event.delta) ? event.delta : {};
                if (typeof delta.text === "string") {
                    openBlock(index, "text", out);
                    out.push({
                        type: "block_delta",
                        index,
                        delta: { type: "text", text: delta.text }
                    });
                } else if (isRecord(delta.toolUse)) {
                    const input = asString(delta.toolUse.input) ?? "";
                    if (!open.has(index)) {
                        // Tool delta without a start: shouldn't happen.
                        break;
                    }
                    out.push({
                        type: "block_delta",
                        index,
                        delta: { type: "tool_input", partialJson: input }
                    });
                } else if (isRecord(delta.reasoningContent)) {
                    const rc = delta.reasoningContent;
                    if (typeof rc.redactedContent === "string") {
                        openBlock(
                            index,
                            "redacted_thinking",
                            out,
                            rc.redactedContent
                        );
                    } else if (typeof rc.text === "string") {
                        openBlock(index, "thinking", out);
                        out.push({
                            type: "block_delta",
                            index,
                            delta: { type: "thinking", text: rc.text }
                        });
                    } else if (typeof rc.signature === "string") {
                        openBlock(index, "thinking", out);
                        out.push({
                            type: "block_delta",
                            index,
                            delta: {
                                type: "signature",
                                signature: rc.signature
                            }
                        });
                    }
                }
                break;
            }
            case "contentBlockStop":
                if (open.has(index)) {
                    open.delete(index);
                    out.push({ type: "block_stop", index });
                }
                break;
            case "messageStop": {
                finished = true;
                const extra = isRecord(event.additionalModelResponseFields)
                    ? event.additionalModelResponseFields
                    : {};
                out.push({
                    type: "finish",
                    stopReason: mapStopReason(event.stopReason),
                    stopSequence: asString(extra.stop_sequence) ?? null
                });
                break;
            }
            case "metadata": {
                const usage = parseUsage(event.usage);
                if (Object.keys(usage).length > 0) {
                    out.push({ type: "usage", usage });
                }
                if (!ended) {
                    ended = true;
                    out.push({ type: "end" });
                }
                break;
            }
        }
    };

    return {
        push(chunk) {
            const out: IrStreamEvent[] = [];
            if (failed) return out;
            let messages;
            try {
                messages = decoder.push(chunk);
            } catch (e) {
                failed = true;
                out.push({
                    type: "error",
                    message:
                        e instanceof Error
                            ? e.message
                            : "Malformed provider event stream"
                });
                return out;
            }
            for (const message of messages) {
                const error = eventStreamError(message);
                if (error) {
                    out.push({ type: "error", message: error.message });
                    continue;
                }
                let payload: unknown;
                try {
                    payload = JSON.parse(
                        Buffer.from(message.payload).toString("utf8")
                    );
                } catch {
                    continue;
                }
                if (!isRecord(payload)) continue;
                let eventType = asString(message.headers[":event-type"]);
                // Tolerate the wrapped form {"contentBlockDelta": {...}}.
                if (!eventType || isRecord(payload[eventType])) {
                    const wrapper = payload;
                    const key = STREAM_EVENTS.find((k) => isRecord(wrapper[k]));
                    if (key) {
                        eventType = key;
                        payload = wrapper[key];
                    }
                }
                if (!eventType || !isRecord(payload)) continue;
                if (/exception$/i.test(eventType)) {
                    out.push({
                        type: "error",
                        message:
                            asString(payload.message) ??
                            asString(payload.Message) ??
                            eventType
                    });
                    continue;
                }
                handleEvent(eventType, payload, out);
            }
            return out;
        },
        end() {
            if (finished && !ended && !failed) {
                ended = true;
                return [{ type: "end" }];
            }
            return [];
        }
    };
}

// ---------------------------------------------------------------------------
// Client adapter

function createBedrockConverseStreamEncoder(): StreamEncoder {
    return {
        contentType: "application/vnd.amazon.eventstream",
        encode(event) {
            switch (event.type) {
                case "start":
                    return encodeEventStreamEvent("messageStart", {
                        role: "assistant"
                    });
                case "block_start":
                    if (event.block.type === "tool_use") {
                        return encodeEventStreamEvent("contentBlockStart", {
                            contentBlockIndex: event.index,
                            start: {
                                toolUse: {
                                    toolUseId: sanitizeToolId(event.block.id),
                                    name: event.block.name
                                }
                            }
                        });
                    }
                    if (event.block.type === "redacted_thinking") {
                        return encodeEventStreamEvent("contentBlockDelta", {
                            contentBlockIndex: event.index,
                            delta: {
                                reasoningContent: {
                                    redactedContent: event.block.data
                                }
                            }
                        });
                    }
                    // Text and reasoning blocks open with their first delta.
                    return "";
                case "block_delta": {
                    let delta: Record<string, unknown>;
                    switch (event.delta.type) {
                        case "text":
                            delta = { text: event.delta.text };
                            break;
                        case "thinking":
                            delta = {
                                reasoningContent: { text: event.delta.text }
                            };
                            break;
                        case "signature":
                            delta = {
                                reasoningContent: {
                                    signature: event.delta.signature
                                }
                            };
                            break;
                        case "tool_input":
                            delta = {
                                toolUse: { input: event.delta.partialJson }
                            };
                            break;
                    }
                    return encodeEventStreamEvent("contentBlockDelta", {
                        contentBlockIndex: event.index,
                        delta
                    });
                }
                case "block_stop":
                    return encodeEventStreamEvent("contentBlockStop", {
                        contentBlockIndex: event.index
                    });
                case "finish":
                    // Bedrock sends usage in a metadata event right after
                    // messageStop.
                    return Buffer.concat([
                        encodeEventStreamEvent("messageStop", {
                            stopReason: renderStopReason(event.stopReason)
                        }),
                        encodeEventStreamEvent("metadata", {
                            usage: renderUsage({
                                ...emptyIrUsage(),
                                ...event.usage
                            }),
                            metrics: { latencyMs: 0 }
                        })
                    ]);
                case "error":
                    return encodeEventStreamMessage(
                        {
                            ":exception-type": "internalServerException",
                            ":content-type": "application/json",
                            ":message-type": "exception"
                        },
                        JSON.stringify({ message: event.message })
                    );
                case "usage":
                case "end":
                    return "";
            }
        }
    };
}

export const bedrockConverseClient: ClientAdapter = {
    parseRequest({ body, params, path }) {
        return parseBedrockConverseRequest(
            body,
            params.model ?? "",
            path.includes("/converse-stream")
        );
    },
    renderResponse(response: IrResponse, _ctx: ResponseContext) {
        return {
            output: {
                message: {
                    role: "assistant",
                    content: response.content
                        .map(renderResponseBlock)
                        .filter((b) => b != null)
                }
            },
            stopReason: renderStopReason(response.stopReason),
            usage: renderUsage(response.usage),
            metrics: { latencyMs: 0 }
        };
    },
    createStreamEncoder: () => createBedrockConverseStreamEncoder()
};

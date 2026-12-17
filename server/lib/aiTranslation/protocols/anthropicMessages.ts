import type {
    IrBlock,
    IrDocumentBlock,
    IrImageBlock,
    IrImageSource,
    IrMessage,
    IrReasoningEffort,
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
import {
    EventStreamDecoder,
    eventStreamError
} from "@server/lib/aiTranslation/awsEventStream";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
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
    parseCacheControl,
    randomId,
    renderCacheControl
} from "@server/lib/aiTranslation/util";
import {
    claudeSupportsBedrockCacheTtl,
    claudeSupportsNativeStructuredOutput
} from "@server/lib/aiTranslation/modelFamily";
import { planClaudeThinking } from "@server/lib/aiTranslation/claudeThinking";

// Anthropic Messages API (`POST /v1/messages`), plus the same body sent
// through Bedrock InvokeModel and Vertex AI rawPredict.

export const ANTHROPIC_VERSION = "2023-06-01";
const BEDROCK_ANTHROPIC_VERSION = "bedrock-2023-05-31";
const VERTEX_ANTHROPIC_VERSION = "vertex-2023-10-16";

const KNOWN_REQUEST_KEYS = new Set([
    "messages",
    "system",
    "max_tokens",
    "temperature",
    "top_p",
    "top_k",
    "stop_sequences",
    "tools",
    "tool_choice",
    "metadata",
    "thinking",
    "output_format",
    "output_config",
    "anthropic_version",
    // Accepted and ignored: no effect on what the model is asked.
    "service_tier"
]);

// ---------------------------------------------------------------------------
// Parsing (client side)

function parseSource(source: unknown): IrImageSource | null {
    if (!isRecord(source)) return null;
    if (source.type === "base64" && typeof source.data === "string") {
        return {
            kind: "base64",
            mediaType:
                asString(source.media_type) ?? "application/octet-stream",
            data: source.data
        };
    }
    if (source.type === "url" && typeof source.url === "string") {
        return { kind: "url", url: source.url };
    }
    return null;
}

function parseContentBlock(block: unknown, ignored: string[]): IrBlock | null {
    const parsed = parseContentBlockInner(block, ignored);
    if (parsed && isRecord(block)) {
        const cache = parseCacheControl(block.cache_control);
        if (
            cache &&
            parsed.type !== "thinking" &&
            parsed.type !== "redacted_thinking"
        ) {
            parsed.cache = cache;
        }
    }
    return parsed;
}

function parseContentBlockInner(
    block: unknown,
    ignored: string[]
): IrBlock | null {
    if (typeof block === "string") {
        return { type: "text", text: block };
    }
    if (!isRecord(block)) return null;
    switch (block.type) {
        case "text":
            return { type: "text", text: asString(block.text) ?? "" };
        case "image": {
            const source = parseSource(block.source);
            return source ? { type: "image", source } : null;
        }
        case "document": {
            const src = block.source;
            if (isRecord(src) && src.type === "text") {
                return { type: "text", text: asString(src.data) ?? "" };
            }
            const source = parseSource(src);
            return source
                ? {
                      type: "document",
                      source,
                      filename: asString(block.title)
                  }
                : null;
        }
        case "tool_use":
            return {
                type: "tool_use",
                id: asString(block.id) ?? randomId("toolu_"),
                name: asString(block.name) ?? "tool",
                input: isRecord(block.input) ? block.input : {}
            };
        case "tool_result": {
            const content: Array<IrTextBlock | IrImageBlock | IrDocumentBlock> =
                [];
            if (typeof block.content === "string") {
                content.push({ type: "text", text: block.content });
            } else if (Array.isArray(block.content)) {
                for (const inner of block.content) {
                    const parsed = parseContentBlock(inner, ignored);
                    if (
                        parsed &&
                        (parsed.type === "text" ||
                            parsed.type === "image" ||
                            parsed.type === "document")
                    ) {
                        content.push(parsed);
                    }
                }
            }
            return {
                type: "tool_result",
                toolUseId: asString(block.tool_use_id) ?? "",
                content,
                isError: block.is_error === true ? true : undefined
            };
        }
        case "thinking":
            return {
                type: "thinking",
                text: asString(block.thinking) ?? "",
                signature: asString(block.signature) || undefined
            };
        case "redacted_thinking":
            return {
                type: "redacted_thinking",
                data: asString(block.data) ?? ""
            };
        default:
            // server_tool_use, web_search_tool_result, container_upload, ...
            noteParam(ignored, `content.${String(block.type)}`);
            return null;
    }
}

function parseContent(content: unknown, ignored: string[]): IrBlock[] {
    if (typeof content === "string") {
        return content ? [{ type: "text", text: content }] : [];
    }
    if (!Array.isArray(content)) return [];
    const out: IrBlock[] = [];
    for (const block of content) {
        const parsed = parseContentBlock(block, ignored);
        if (parsed) out.push(parsed);
    }
    return out;
}

function parseToolChoice(raw: unknown): {
    choice?: IrToolChoice;
    disableParallel?: boolean;
} {
    if (!isRecord(raw)) return {};
    const disableParallel =
        raw.disable_parallel_tool_use === true ? true : undefined;
    switch (raw.type) {
        case "auto":
            return { choice: { type: "auto" }, disableParallel };
        case "any":
            return { choice: { type: "required" }, disableParallel };
        case "none":
            return { choice: { type: "none" }, disableParallel };
        case "tool":
            return {
                choice: { type: "tool", name: asString(raw.name) ?? "" },
                disableParallel
            };
        default:
            return {};
    }
}

export function parseAnthropicRequest(
    body: any,
    modelOverride?: string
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
    if (typeof body.system === "string") {
        if (body.system) system.push({ type: "text", text: body.system });
    } else if (Array.isArray(body.system)) {
        for (const block of body.system) {
            if (isRecord(block) && typeof block.text === "string") {
                const cache = parseCacheControl(block.cache_control);
                system.push({
                    type: "text",
                    text: block.text,
                    ...(cache ? { cache } : {})
                });
            }
        }
    }

    const messages: IrMessage[] = [];
    for (const m of body.messages) {
        if (!isRecord(m)) continue;
        const role = m.role === "assistant" ? "assistant" : "user";
        messages.push({ role, content: parseContent(m.content, ignored) });
    }

    const tools: IrTool[] = [];
    if (Array.isArray(body.tools)) {
        for (const t of body.tools) {
            if (!isRecord(t)) continue;
            // Server tools (web_search_20250305, bash_20250124, ...) carry a
            // versioned `type` and run on Anthropic's side.
            if (typeof t.type === "string" && t.type !== "custom") {
                noteParam(ignored, `tools.${t.type}`);
                continue;
            }
            const cache = parseCacheControl(t.cache_control);
            tools.push({
                name: asString(t.name) ?? "tool",
                description: asString(t.description),
                inputSchema: isRecord(t.input_schema)
                    ? t.input_schema
                    : { type: "object", properties: {} },
                ...(cache ? { cache } : {})
            });
        }
    }

    const { choice, disableParallel } = parseToolChoice(body.tool_choice);

    const outputConfig = isRecord(body.output_config) ? body.output_config : {};
    const effort = parseEffort(outputConfig.effort);

    let reasoning: IrRequest["reasoning"];
    if (isRecord(body.thinking)) {
        if (body.thinking.type === "enabled") {
            reasoning = {
                enabled: true,
                budgetTokens: asNumber(body.thinking.budget_tokens),
                ...(effort ? { effort } : {})
            };
        } else if (body.thinking.type === "adaptive") {
            reasoning = { enabled: true, effort: effort ?? "medium" };
        } else if (body.thinking.type === "disabled") {
            reasoning = { enabled: false };
        }
    }

    // Structured output: `output_config.format`, or the older beta field
    // `output_format`.
    const format = isRecord(outputConfig.format)
        ? outputConfig.format
        : isRecord(body.output_format)
          ? body.output_format
          : null;
    let responseFormat: IrRequest["responseFormat"];
    if (format && format.type === "json_schema" && isRecord(format.schema)) {
        responseFormat = {
            type: "json_schema",
            name: "response",
            schema: format.schema
        };
    }

    const metadata = isRecord(body.metadata) ? body.metadata : undefined;

    return {
        model: modelOverride ?? asString(body.model) ?? "",
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        toolChoice: choice,
        parallelToolCalls: disableParallel ? false : undefined,
        maxTokens: asNumber(body.max_tokens),
        temperature: asNumber(body.temperature),
        topP: asNumber(body.top_p),
        topK: asNumber(body.top_k),
        stop: Array.isArray(body.stop_sequences)
            ? body.stop_sequences.filter(
                  (s: unknown): s is string => typeof s === "string"
              )
            : undefined,
        responseFormat,
        reasoning,
        stream: body.stream === true,
        user: asString(metadata?.user_id),
        ignoredParams: ignored
    };
}

function parseEffort(raw: unknown): IrReasoningEffort | undefined {
    switch (raw) {
        case "low":
        case "medium":
        case "high":
            return raw;
        // Levels above high: the IR's highest.
        case "xhigh":
        case "max":
            return "high";
        default:
            return undefined;
    }
}

// ---------------------------------------------------------------------------
// Rendering (provider side)

// Where an Anthropic body is sent. Native features of the Anthropic API
// (structured output, effort, cache TTLs) are only used there; Bedrock and
// Vertex get the forms every Claude platform accepts.
export type AnthropicTarget = "anthropic" | "bedrock" | "vertex";

/**
 * Whether a json_schema answer can use native structured output
 * (`output_config.format`): Claude 4.5+ on every platform. Like LiteLLM, a
 * schema with an open object (one allowing extra properties, which native
 * output can't) uses the tool fallback instead, unless thinking or client
 * tools make that fallback worse.
 */
export function anthropicNativeJsonSchema(
    model: string,
    request?: Pick<IrRequest, "responseFormat" | "reasoning" | "tools">
): boolean {
    if (!claudeSupportsNativeStructuredOutput(model)) return false;
    const format = request?.responseFormat;
    if (
        format?.type === "json_schema" &&
        schemaHasOpenObject(format.schema) &&
        !request?.reasoning?.enabled &&
        !(request?.tools && request.tools.length > 0)
    ) {
        return false;
    }
    return true;
}

function schemaHasOpenObject(schema: unknown): boolean {
    if (Array.isArray(schema)) return schema.some(schemaHasOpenObject);
    if (!isRecord(schema)) return false;
    const isObject =
        schema.type === "object" ||
        (Array.isArray(schema.type) && schema.type.includes("object"));
    if (
        isObject &&
        (schema.additionalProperties === true ||
            isRecord(schema.additionalProperties) ||
            (schema.properties === undefined &&
                schema.additionalProperties !== false))
    ) {
        return true;
    }
    return Object.values(schema).some(
        (v) => (isRecord(v) || Array.isArray(v)) && schemaHasOpenObject(v)
    );
}

// String formats structured output accepts; others are moved to the
// description.
const SUPPORTED_STRING_FORMATS = new Set([
    "date-time",
    "time",
    "date",
    "duration",
    "email",
    "hostname",
    "uri",
    "ipv4",
    "ipv6",
    "uuid"
]);

// Schema keywords Anthropic's structured output doesn't enforce. They are
// moved into the description so the model still sees them.
const UNSUPPORTED_SCHEMA_KEYWORDS = [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "maxItems",
    "uniqueItems",
    "minProperties",
    "maxProperties"
];

/**
 * A JSON Schema reshaped for Anthropic structured output: objects closed
 * with `additionalProperties: false`, `oneOf` as `anyOf`, and unsupported
 * constraints (plus `minItems` above 1) moved into the description.
 */
export function anthropicOutputSchema(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(anthropicOutputSchema);
    if (!isRecord(schema)) return schema;
    const out: Record<string, unknown> = {};
    const notes: string[] = [];
    for (const [key, value] of Object.entries(schema)) {
        if (
            UNSUPPORTED_SCHEMA_KEYWORDS.includes(key) ||
            key === "not" ||
            (key === "minItems" && typeof value === "number" && value > 1) ||
            (key === "format" &&
                typeof value === "string" &&
                !SUPPORTED_STRING_FORMATS.has(value))
        ) {
            notes.push(`${key}: ${JSON.stringify(value)}`);
            continue;
        }
        if (key === "oneOf") {
            out.anyOf = anthropicOutputSchema(value);
            continue;
        }
        if (
            key === "properties" ||
            key === "$defs" ||
            key === "definitions" ||
            key === "patternProperties"
        ) {
            out[key] = isRecord(value)
                ? Object.fromEntries(
                      Object.entries(value).map(([k, v]) => [
                          k,
                          anthropicOutputSchema(v)
                      ])
                  )
                : value;
            continue;
        }
        if (
            key === "items" ||
            key === "anyOf" ||
            key === "allOf" ||
            key === "prefixItems" ||
            key === "additionalProperties"
        ) {
            out[key] = anthropicOutputSchema(value);
            continue;
        }
        out[key] = value;
    }
    const isObject =
        out.type === "object" ||
        (Array.isArray(out.type) && out.type.includes("object")) ||
        isRecord(out.properties);
    if (isObject) out.additionalProperties = false;
    if (notes.length > 0) {
        const description =
            typeof out.description === "string" ? `${out.description} ` : "";
        out.description = `${description}(${notes.join(", ")})`;
    }
    return out;
}

/**
 * In a tool-use loop (the last turn returns tool results), Anthropic
 * requires the assistant turn that called the tools to start with its
 * thinking when thinking is on. History from another format has none, so
 * thinking has to stay off for the request.
 */
function toolLoopLacksThinking(
    messages: Array<{ role: string; content: Record<string, unknown>[] }>
): boolean {
    const last = messages[messages.length - 1];
    if (
        !last ||
        last.role !== "user" ||
        !last.content.some((b) => b.type === "tool_result")
    ) {
        return false;
    }
    const previous = messages[messages.length - 2];
    if (!previous || previous.role !== "assistant") return false;
    const first = previous.content[0];
    return !(
        first &&
        (first.type === "thinking" || first.type === "redacted_thinking")
    );
}

function sanitizeToolId(id: string): string {
    const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, "_");
    return cleaned || randomId("toolu_");
}

function renderSource(source: IrImageSource): Record<string, unknown> {
    return source.kind === "base64"
        ? { type: "base64", media_type: source.mediaType, data: source.data }
        : { type: "url", url: source.url };
}

function renderBlock(
    block: IrBlock,
    role: "user" | "assistant",
    allowTtl: boolean
): Record<string, unknown> | null {
    const rendered = renderBlockInner(block, role, allowTtl);
    if (
        rendered &&
        block.type !== "thinking" &&
        block.type !== "redacted_thinking"
    ) {
        Object.assign(rendered, renderCacheControl(block.cache, allowTtl));
    }
    return rendered;
}

function renderBlockInner(
    block: IrBlock,
    role: "user" | "assistant",
    allowTtl: boolean
): Record<string, unknown> | null {
    switch (block.type) {
        case "text":
            return block.text ? { type: "text", text: block.text } : null;
        case "image":
            return { type: "image", source: renderSource(block.source) };
        case "document":
            return {
                type: "document",
                source: renderSource(block.source),
                ...(block.filename ? { title: block.filename } : {})
            };
        case "tool_use":
            return {
                type: "tool_use",
                id: sanitizeToolId(block.id),
                name: block.name,
                input: block.input
            };
        case "tool_result": {
            const content = block.content
                .map((c) => renderBlock(c, "user", allowTtl))
                .filter((c): c is Record<string, unknown> => c != null);
            return {
                type: "tool_result",
                tool_use_id: sanitizeToolId(block.toolUseId),
                content,
                ...(block.isError ? { is_error: true } : {})
            };
        }
        case "thinking":
            // Anthropic rejects thinking blocks it didn't sign; ones from
            // another provider are dropped from the history.
            if (role !== "assistant" || !block.signature) return null;
            return {
                type: "thinking",
                thinking: block.text,
                signature: block.signature
            };
        case "redacted_thinking":
            return role === "assistant"
                ? { type: "redacted_thinking", data: block.data }
                : null;
    }
}

function renderMessages(
    messages: IrMessage[],
    allowTtl: boolean
): Array<{ role: string; content: Record<string, unknown>[] }> {
    const out: { role: string; content: Record<string, unknown>[] }[] = [];
    for (const message of messages) {
        let content = message.content
            .map((b) => renderBlock(b, message.role, allowTtl))
            .filter((b): b is Record<string, unknown> => b != null);
        if (message.role === "user") {
            // tool_result blocks must come first in a user turn.
            content = [
                ...content.filter((b) => b.type === "tool_result"),
                ...content.filter((b) => b.type !== "tool_result")
            ];
        }
        if (content.length === 0) continue;
        const last = out[out.length - 1];
        if (last && last.role === message.role) {
            last.content.push(...content);
            if (message.role === "user") {
                last.content = [
                    ...last.content.filter((b) => b.type === "tool_result"),
                    ...last.content.filter((b) => b.type !== "tool_result")
                ];
            }
        } else {
            out.push({ role: message.role, content });
        }
    }
    return out;
}

function renderToolChoice(
    choice: IrToolChoice | undefined,
    parallel: boolean | undefined
): Record<string, unknown> | undefined {
    let out: Record<string, unknown> | undefined;
    switch (choice?.type) {
        case "auto":
            out = { type: "auto" };
            break;
        case "required":
            out = { type: "any" };
            break;
        case "none":
            out = { type: "none" };
            break;
        case "tool":
            out = { type: "tool", name: choice.name };
            break;
    }
    if (parallel === false) {
        out = { ...(out ?? { type: "auto" }), disable_parallel_tool_use: true };
    }
    return out;
}

function renderAnthropicBody(
    ir: IrRequest,
    ctx: RenderRequestContext,
    dropped: string[],
    target: AnthropicTarget,
    // Beta flags the body needs; the caller sends them the platform's way.
    betas: string[]
): Record<string, unknown> {
    // Cache TTLs: Bedrock takes one on Claude 4.5+ only.
    const allowTtl =
        target !== "bedrock" ||
        claudeSupportsBedrockCacheTtl(ctx.upstreamModel);
    const body: Record<string, unknown> = {};
    if (ir.system.length > 0) {
        body.system = ir.system.map((b) => ({
            type: "text",
            text: b.text,
            ...renderCacheControl(b.cache, allowTtl)
        }));
    }
    const messages = renderMessages(ir.messages, allowTtl);
    body.messages = messages;
    const outputConfig: Record<string, unknown> = {};

    let maxTokens = ir.maxTokens ?? ctx.defaultMaxTokens;
    let thinking: Record<string, unknown> | undefined;
    // Anthropic rejects a forced tool choice while thinking.
    const forcedTool =
        ir.toolChoice?.type === "tool" || ir.toolChoice?.type === "required";
    if (
        ir.reasoning?.enabled &&
        !forcedTool &&
        !toolLoopLacksThinking(messages)
    ) {
        const plan = planClaudeThinking({
            model: ctx.upstreamModel,
            reasoning: ir.reasoning,
            maxTokens: ir.maxTokens,
            defaultMaxTokens: ctx.defaultMaxTokens
        });
        thinking = plan.thinking;
        maxTokens = plan.maxTokens ?? ctx.defaultMaxTokens;
        if (plan.effort) outputConfig.effort = plan.effort;
        betas.push(...plan.betas);
    }
    body.max_tokens = maxTokens;
    if (thinking) body.thinking = thinking;

    // Extended thinking requires the default temperature and no top_k.
    if (!thinking) {
        if (ir.temperature !== undefined) {
            body.temperature = Math.min(1, Math.max(0, ir.temperature));
        }
        if (ir.topK !== undefined) body.top_k = ir.topK;
        if (ir.topP !== undefined) body.top_p = ir.topP;
    } else if (ir.topP !== undefined && ir.topP >= 0.95) {
        body.top_p = ir.topP;
    }

    if (ir.stop && ir.stop.length > 0) body.stop_sequences = ir.stop;

    if (ir.tools && ir.tools.length > 0 && ir.toolChoice?.type !== "none") {
        body.tools = ir.tools.map((t) => ({
            name: t.name,
            ...(t.description ? { description: t.description } : {}),
            input_schema: t.inputSchema,
            ...renderCacheControl(t.cache, allowTtl)
        }));
        const choice = renderToolChoice(ir.toolChoice, ir.parallelToolCalls);
        if (choice) body.tool_choice = choice;
    }

    if (ir.user) body.metadata = { user_id: ir.user };

    if (ir.seed !== undefined) noteParam(dropped, "seed");
    if (ir.frequencyPenalty !== undefined)
        noteParam(dropped, "frequency_penalty");
    if (ir.presencePenalty !== undefined)
        noteParam(dropped, "presence_penalty");
    if (ir.responseFormat?.type === "json_object") {
        // No JSON mode; ask for it in the system prompt instead.
        const system = (body.system as Record<string, unknown>[]) ?? [];
        system.push({
            type: "text",
            text: "Respond only with a single valid JSON object."
        });
        body.system = system;
    } else if (
        ir.responseFormat?.type === "json_schema" &&
        claudeSupportsNativeStructuredOutput(ctx.upstreamModel)
    ) {
        outputConfig.format = {
            type: "json_schema",
            schema: anthropicOutputSchema(ir.responseFormat.schema)
        };
    } else if (ir.responseFormat?.type === "json_schema") {
        // translate.ts emulates json_schema with a tool before rendering
        // for targets without native support; reaching here means it didn't.
        noteParam(dropped, "response_format");
    }
    if (Object.keys(outputConfig).length > 0) {
        body.output_config = outputConfig;
    }
    return body;
}

export const anthropicUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const betas: string[] = [];
        const body = renderAnthropicBody(ir, ctx, dropped, "anthropic", betas);
        return {
            path: "/v1/messages",
            body: {
                model: ctx.upstreamModel,
                ...body,
                ...(ir.stream ? { stream: true } : {})
            },
            headers: {
                "anthropic-version": ANTHROPIC_VERSION,
                ...(betas.length > 0
                    ? { "anthropic-beta": betas.join(",") }
                    : {})
            },
            dropped
        };
    },
    parseResponse: parseAnthropicResponse,
    createStreamDecoder: () => createAnthropicSseDecoder()
};

/** Claude on Bedrock InvokeModel: Anthropic body, model and stream in the path. */
export const bedrockInvokeUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const betas: string[] = [];
        const body = renderAnthropicBody(ir, ctx, dropped, "bedrock", betas);
        const model = encodeURIComponent(ctx.upstreamModel);
        return {
            path: `/model/${model}/${ir.stream ? "invoke-with-response-stream" : "invoke"}`,
            body: {
                anthropic_version: BEDROCK_ANTHROPIC_VERSION,
                ...body,
                // Bedrock takes beta flags in the body.
                ...(betas.length > 0 ? { anthropic_beta: betas } : {})
            },
            headers: {},
            dropped
        };
    },
    parseResponse: parseAnthropicResponse,
    createStreamDecoder: () => createBedrockInvokeDecoder()
};

/** Claude on Vertex AI rawPredict: Anthropic body, model in the path. */
export const vertexRawPredictUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        if (!ctx.vertex) {
            throw new TranslationError(
                "This Vertex AI provider has no project configured. Include /v1/projects/<project>/locations/<location> in its upstream URL or use a service account credential.",
                500,
                "internal"
            );
        }
        const dropped: string[] = [];
        const betas: string[] = [];
        const body = renderAnthropicBody(ir, ctx, dropped, "vertex", betas);
        if (betas.length > 0) body.anthropic_beta = betas;
        const { project, location } = ctx.vertex;
        return {
            path: `/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/anthropic/models/${encodeURIComponent(ctx.upstreamModel)}:${ir.stream ? "streamRawPredict" : "rawPredict"}`,
            body: {
                anthropic_version: VERTEX_ANTHROPIC_VERSION,
                ...body,
                ...(ir.stream ? { stream: true } : {})
            },
            headers: {},
            dropped
        };
    },
    parseResponse: parseAnthropicResponse,
    createStreamDecoder: () => createAnthropicSseDecoder()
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
        case "refusal":
            return "refusal";
        case "pause_turn":
            return "pause_turn";
        default:
            return "end_turn";
    }
}

function parseUsage(usage: unknown): Partial<IrUsage> {
    if (!isRecord(usage)) return {};
    const out: Partial<IrUsage> = {};
    const input = asNumber(usage.input_tokens);
    const output = asNumber(usage.output_tokens);
    const cacheRead = asNumber(usage.cache_read_input_tokens);
    const cacheWrite = asNumber(usage.cache_creation_input_tokens);
    if (input !== undefined) out.inputTokens = input;
    if (output !== undefined) out.outputTokens = output;
    if (cacheRead !== undefined) out.cacheReadTokens = cacheRead;
    if (cacheWrite !== undefined) out.cacheWriteTokens = cacheWrite;
    return out;
}

export function parseAnthropicResponse(body: any): IrResponse {
    if (!isRecord(body)) {
        throw new Error("Provider response is not a JSON object");
    }
    const ignored: string[] = [];
    const content = parseContent(body.content, ignored).filter(
        (b) => b.type !== "tool_result"
    );
    return {
        id: asString(body.id) ?? randomId("msg_"),
        model: asString(body.model) ?? "",
        content,
        stopReason: mapStopReason(body.stop_reason),
        stopSequence: asString(body.stop_sequence) ?? null,
        usage: { ...emptyIrUsage(), ...parseUsage(body.usage) }
    };
}

function renderUsage(usage: IrUsage): Record<string, number> {
    return {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_input_tokens: usage.cacheReadTokens,
        cache_creation_input_tokens: usage.cacheWriteTokens
    };
}

function renderResponseBlock(block: IrBlock): Record<string, unknown> | null {
    switch (block.type) {
        case "text":
            return { type: "text", text: block.text };
        case "tool_use":
            return {
                type: "tool_use",
                id: sanitizeToolId(block.id),
                name: block.name,
                input: block.input
            };
        case "thinking":
            return {
                type: "thinking",
                thinking: block.text,
                signature: block.signature ?? ""
            };
        case "redacted_thinking":
            return { type: "redacted_thinking", data: block.data };
        default:
            return null;
    }
}

function renderStopReason(reason: IrStopReason): string {
    switch (reason) {
        case "content_filter":
            return "refusal";
        default:
            return reason;
    }
}

// ---------------------------------------------------------------------------
// Stream decoding (provider side)

function decodeAnthropicEvent(parsed: unknown, out: IrStreamEvent[]): void {
    if (!isRecord(parsed)) return;
    switch (parsed.type) {
        case "message_start": {
            const message = isRecord(parsed.message) ? parsed.message : {};
            out.push({
                type: "start",
                id: asString(message.id),
                model: asString(message.model),
                usage: parseUsage(message.usage)
            });
            break;
        }
        case "content_block_start": {
            const index = asNumber(parsed.index) ?? 0;
            const block = isRecord(parsed.content_block)
                ? parsed.content_block
                : {};
            if (block.type === "text") {
                out.push({
                    type: "block_start",
                    index,
                    block: { type: "text" }
                });
                if (typeof block.text === "string" && block.text) {
                    out.push({
                        type: "block_delta",
                        index,
                        delta: { type: "text", text: block.text }
                    });
                }
            } else if (block.type === "thinking") {
                out.push({
                    type: "block_start",
                    index,
                    block: { type: "thinking" }
                });
            } else if (block.type === "redacted_thinking") {
                out.push({
                    type: "block_start",
                    index,
                    block: {
                        type: "redacted_thinking",
                        data: asString(block.data) ?? ""
                    }
                });
            } else if (block.type === "tool_use") {
                out.push({
                    type: "block_start",
                    index,
                    block: {
                        type: "tool_use",
                        id: asString(block.id) ?? randomId("toolu_"),
                        name: asString(block.name) ?? "tool"
                    }
                });
            }
            break;
        }
        case "content_block_delta": {
            const index = asNumber(parsed.index) ?? 0;
            const delta = isRecord(parsed.delta) ? parsed.delta : {};
            if (delta.type === "text_delta") {
                out.push({
                    type: "block_delta",
                    index,
                    delta: { type: "text", text: asString(delta.text) ?? "" }
                });
            } else if (delta.type === "input_json_delta") {
                out.push({
                    type: "block_delta",
                    index,
                    delta: {
                        type: "tool_input",
                        partialJson: asString(delta.partial_json) ?? ""
                    }
                });
            } else if (delta.type === "thinking_delta") {
                out.push({
                    type: "block_delta",
                    index,
                    delta: {
                        type: "thinking",
                        text: asString(delta.thinking) ?? ""
                    }
                });
            } else if (delta.type === "signature_delta") {
                out.push({
                    type: "block_delta",
                    index,
                    delta: {
                        type: "signature",
                        signature: asString(delta.signature) ?? ""
                    }
                });
            }
            break;
        }
        case "content_block_stop":
            out.push({
                type: "block_stop",
                index: asNumber(parsed.index) ?? 0
            });
            break;
        case "message_delta": {
            const delta = isRecord(parsed.delta) ? parsed.delta : {};
            const usage = parseUsage(parsed.usage);
            if (delta.stop_reason != null) {
                out.push({
                    type: "finish",
                    stopReason: mapStopReason(delta.stop_reason),
                    stopSequence: asString(delta.stop_sequence) ?? null,
                    usage
                });
            } else if (Object.keys(usage).length > 0) {
                out.push({ type: "usage", usage });
            }
            break;
        }
        case "message_stop":
            out.push({ type: "end" });
            break;
        case "error": {
            const error = isRecord(parsed.error) ? parsed.error : {};
            out.push({
                type: "error",
                message: asString(error.message) ?? "Provider stream error"
            });
            break;
        }
    }
}

export function createAnthropicSseDecoder(): StreamDecoder {
    const parser = new SseParser();
    const handle = (messages: { data: string }[]) => {
        const out: IrStreamEvent[] = [];
        for (const m of messages) {
            try {
                decodeAnthropicEvent(JSON.parse(m.data), out);
            } catch {
                // ignore unparsable frames
            }
        }
        return out;
    };
    return {
        push: (chunk) => handle(parser.push(chunk)),
        end: () => handle(parser.end())
    };
}

// invoke-with-response-stream: event-stream messages whose payload is
// {"bytes":"<base64 Anthropic event JSON>"}.
export function createBedrockInvokeDecoder(): StreamDecoder {
    const decoder = new EventStreamDecoder();
    return {
        push(chunk) {
            const out: IrStreamEvent[] = [];
            for (const message of decoder.push(chunk)) {
                const error = eventStreamError(message);
                if (error) {
                    out.push({ type: "error", message: error.message });
                    continue;
                }
                try {
                    const payload = JSON.parse(
                        Buffer.from(message.payload).toString("utf8")
                    );
                    if (typeof payload?.bytes === "string") {
                        decodeAnthropicEvent(
                            JSON.parse(
                                Buffer.from(payload.bytes, "base64").toString(
                                    "utf8"
                                )
                            ),
                            out
                        );
                    }
                } catch {
                    // ignore unparsable messages
                }
            }
            return out;
        },
        end: () => []
    };
}

// ---------------------------------------------------------------------------
// Client adapter

function createAnthropicStreamEncoder(ctx: ResponseContext): StreamEncoder {
    let messageId = randomId("msg_");
    return {
        contentType: "text/event-stream",
        encode(event) {
            switch (event.type) {
                case "start":
                    if (event.id && event.id.startsWith("msg_")) {
                        messageId = event.id;
                    }
                    return sseFrame(
                        {
                            type: "message_start",
                            message: {
                                id: messageId,
                                type: "message",
                                role: "assistant",
                                model: ctx.requestedModel,
                                content: [],
                                stop_reason: null,
                                stop_sequence: null,
                                usage: {
                                    input_tokens: event.usage?.inputTokens ?? 0,
                                    output_tokens: 0,
                                    cache_read_input_tokens:
                                        event.usage?.cacheReadTokens ?? 0,
                                    cache_creation_input_tokens:
                                        event.usage?.cacheWriteTokens ?? 0
                                }
                            }
                        },
                        "message_start"
                    );
                case "block_start": {
                    let contentBlock: Record<string, unknown>;
                    switch (event.block.type) {
                        case "text":
                            contentBlock = { type: "text", text: "" };
                            break;
                        case "thinking":
                            contentBlock = {
                                type: "thinking",
                                thinking: "",
                                signature: ""
                            };
                            break;
                        case "redacted_thinking":
                            contentBlock = {
                                type: "redacted_thinking",
                                data: event.block.data
                            };
                            break;
                        case "tool_use":
                            contentBlock = {
                                type: "tool_use",
                                id: sanitizeToolId(event.block.id),
                                name: event.block.name,
                                input: {}
                            };
                            break;
                    }
                    return sseFrame(
                        {
                            type: "content_block_start",
                            index: event.index,
                            content_block: contentBlock
                        },
                        "content_block_start"
                    );
                }
                case "block_delta": {
                    let delta: Record<string, unknown>;
                    switch (event.delta.type) {
                        case "text":
                            delta = {
                                type: "text_delta",
                                text: event.delta.text
                            };
                            break;
                        case "thinking":
                            delta = {
                                type: "thinking_delta",
                                thinking: event.delta.text
                            };
                            break;
                        case "signature":
                            delta = {
                                type: "signature_delta",
                                signature: event.delta.signature
                            };
                            break;
                        case "tool_input":
                            delta = {
                                type: "input_json_delta",
                                partial_json: event.delta.partialJson
                            };
                            break;
                    }
                    return sseFrame(
                        {
                            type: "content_block_delta",
                            index: event.index,
                            delta
                        },
                        "content_block_delta"
                    );
                }
                case "block_stop":
                    return sseFrame(
                        { type: "content_block_stop", index: event.index },
                        "content_block_stop"
                    );
                case "finish":
                    return sseFrame(
                        {
                            type: "message_delta",
                            delta: {
                                stop_reason: renderStopReason(event.stopReason),
                                stop_sequence: event.stopSequence ?? null
                            },
                            usage: renderUsage({
                                ...emptyIrUsage(),
                                ...event.usage
                            })
                        },
                        "message_delta"
                    );
                case "end":
                    return sseFrame({ type: "message_stop" }, "message_stop");
                case "error":
                    return sseFrame(
                        {
                            type: "error",
                            error: { type: "api_error", message: event.message }
                        },
                        "error"
                    );
                case "usage":
                    return "";
            }
        }
    };
}

export const anthropicClient: ClientAdapter = {
    parseRequest: ({ body }) => parseAnthropicRequest(body),
    renderResponse(response, ctx) {
        return {
            id: response.id.startsWith("msg_") ? response.id : randomId("msg_"),
            type: "message",
            role: "assistant",
            model: ctx.requestedModel,
            content: response.content
                .map(renderResponseBlock)
                .filter((b) => b != null),
            stop_reason: renderStopReason(response.stopReason),
            stop_sequence: response.stopSequence ?? null,
            usage: renderUsage(response.usage)
        };
    },
    createStreamEncoder: createAnthropicStreamEncoder
};

import type { AiCapability } from "@server/lib/aiCapabilities";
import type { AiCapabilityErrorKind } from "@server/lib/aiGatewayAuthError";
import {
    emptyIrUsage,
    mergeIrUsage,
    type IrBlock,
    type IrRequest,
    type IrResponse,
    type IrStopReason,
    type IrStreamBlockStart,
    type IrStreamEvent,
    type IrUsage
} from "@server/lib/aiTranslation/ir";
import {
    anthropicClient,
    anthropicNativeJsonSchema,
    anthropicUpstream,
    bedrockInvokeUpstream,
    vertexRawPredictUpstream
} from "@server/lib/aiTranslation/protocols/anthropicMessages";
import {
    openAiChatClient,
    openAiChatUpstream
} from "@server/lib/aiTranslation/protocols/openaiChat";
import {
    openAiResponsesClient,
    openAiResponsesUpstream
} from "@server/lib/aiTranslation/protocols/openaiResponses";
import {
    geminiClient,
    geminiUpstream,
    vertexGeminiUpstream
} from "@server/lib/aiTranslation/protocols/gemini";
import {
    bedrockConverseClient,
    bedrockConverseUpstream
} from "@server/lib/aiTranslation/protocols/bedrockConverse";
import {
    TranslationError,
    type ClientAdapter,
    type ClientRequestInput,
    type RenderRequestContext,
    type RenderedRequest,
    type ResponseContext,
    type StreamDecoder,
    type StreamEncoder,
    type UpstreamAdapter
} from "@server/lib/aiTranslation/types";
import {
    isRecord,
    stringifyToolArguments
} from "@server/lib/aiTranslation/util";
import {
    anthropicPlatformFor,
    createPlatformStreamTranslator,
    platformBetaMap,
    platformResponseBody,
    renderAnthropicPlatformRequest,
    type AnthropicPlatform
} from "@server/lib/aiTranslation/anthropicPlatform";

export { TranslationError };

const CLIENT_ADAPTERS: Partial<Record<AiCapability, ClientAdapter>> = {
    openai_chat: openAiChatClient,
    openai_responses: openAiResponsesClient,
    anthropic_messages: anthropicClient,
    gemini_generate_content: geminiClient,
    google_generate_content: geminiClient,
    bedrock_converse: bedrockConverseClient
};

const UPSTREAM_ADAPTERS: Partial<Record<AiCapability, UpstreamAdapter>> = {
    openai_chat: openAiChatUpstream,
    openai_responses: openAiResponsesUpstream,
    anthropic_messages: anthropicUpstream,
    bedrock_model_invoke: bedrockInvokeUpstream,
    google_raw_predict: vertexRawPredictUpstream,
    gemini_generate_content: geminiUpstream,
    google_generate_content: vertexGeminiUpstream,
    bedrock_converse: bedrockConverseUpstream
};

// Provider formats whose structured output isn't available everywhere: a
// json_schema response format is emulated with a tool call whose input is
// the answer, unless the model supports it natively.
function needsJsonToolEmulation(
    upstreamCapability: AiCapability,
    model: string,
    ir: IrRequest
): boolean {
    switch (upstreamCapability) {
        case "anthropic_messages":
        case "bedrock_model_invoke":
        case "google_raw_predict":
            return !anthropicNativeJsonSchema(model, ir);
        case "bedrock_converse":
            return true;
        default:
            return false;
    }
}

const JSON_TOOL_NAME = "json_response";

export function getClientAdapter(capability: AiCapability): ClientAdapter {
    const adapter = CLIENT_ADAPTERS[capability];
    if (!adapter) {
        throw new Error(`No client translation for ${capability}`);
    }
    return adapter;
}

export function getUpstreamAdapter(capability: AiCapability): UpstreamAdapter {
    const adapter = UPSTREAM_ADAPTERS[capability];
    if (!adapter) {
        throw new Error(`No provider translation for ${capability}`);
    }
    return adapter;
}

/**
 * Rewrites a json_schema response format into a forced tool call, for
 * provider formats without structured output. Returns the tool name the
 * answer will arrive under, or null when nothing was emulated.
 */
function applyJsonToolEmulation(ir: IrRequest): string | null {
    const format = ir.responseFormat;
    if (format?.type !== "json_schema") {
        return null;
    }
    let name = JSON_TOOL_NAME;
    while (ir.tools?.some((t) => t.name === name)) {
        name = `_${name}`;
    }
    const tool = {
        name,
        description:
            format.description ??
            "Respond by calling this tool with your final answer as its input.",
        inputSchema: format.schema
    };
    const hadTools = (ir.tools?.length ?? 0) > 0;
    ir.tools = [...(ir.tools ?? []), tool];
    // Claude rejects a forced tool choice while thinking, so with thinking
    // on the tool is only asked for, like when the client has tools.
    if (!hadTools && !ir.reasoning?.enabled) {
        ir.toolChoice = { type: "tool", name };
    } else {
        ir.system = [
            ...ir.system,
            {
                type: "text",
                text: `When you have your final answer, call the ${name} tool with it.`
            }
        ];
    }
    ir.responseFormat = undefined;
    return name;
}

export type TranslatedRequest = {
    // The parsed request; null when it went through natively (see
    // anthropicPlatform.ts) without being parsed.
    ir: IrRequest | null;
    rendered: RenderedRequest;
    stream: boolean;
    // OpenAI Chat `stream_options.include_usage` from the client.
    includeUsage: boolean;
    // Tool name a json_schema answer is emulated with, if any.
    jsonToolName: string | null;
    // Params dropped silently (dropUnsupportedParams on).
    dropped: string[];
};

/**
 * Parses a client request and renders it for the provider. Throws a
 * TranslationError when the request can't be translated, including when
 * fields would be lost and the provider doesn't allow dropping them.
 */
export function translateRequest(args: {
    clientCapability: AiCapability;
    upstreamCapability: AiCapability;
    input: ClientRequestInput;
    ctx: RenderRequestContext;
    dropUnsupportedParams: boolean;
    // Beta flags to pass on to Bedrock / Vertex, per platform; replaces the
    // built-in tables (taken from LiteLLM) when set.
    anthropicBetas?: Partial<Record<AnthropicPlatform, string[]>>;
}): TranslatedRequest {
    const platform = anthropicPlatformFor(
        args.clientCapability,
        args.upstreamCapability
    );
    if (platform) {
        const request = renderAnthropicPlatformRequest({
            platform,
            input: args.input,
            ctx: args.ctx,
            betaMap: platformBetaMap(platform, args.anthropicBetas?.[platform])
        });
        if (request.dropped.length > 0 && !args.dropUnsupportedParams) {
            throw new TranslationError(
                `Unsupported parameter${request.dropped.length > 1 ? "s" : ""} for this provider: ${request.dropped.join(", ")}`
            );
        }
        return {
            ir: null,
            rendered: request.rendered,
            stream: request.stream,
            includeUsage: false,
            jsonToolName: null,
            dropped: [
                ...request.dropped,
                ...request.droppedBetas.map((b) => `anthropic-beta.${b}`)
            ]
        };
    }

    const ir = getClientAdapter(args.clientCapability).parseRequest(args.input);
    const jsonToolName = needsJsonToolEmulation(
        args.upstreamCapability,
        args.ctx.upstreamModel,
        ir
    )
        ? applyJsonToolEmulation(ir)
        : null;
    const rendered = getUpstreamAdapter(args.upstreamCapability).renderRequest(
        ir,
        args.ctx
    );
    const dropped = [...new Set([...ir.ignoredParams, ...rendered.dropped])];
    if (dropped.length > 0 && !args.dropUnsupportedParams) {
        throw new TranslationError(
            `Unsupported parameter${dropped.length > 1 ? "s" : ""} for this provider: ${dropped.join(", ")}`
        );
    }
    return {
        ir,
        rendered,
        stream: ir.stream,
        includeUsage: ir.streamIncludeUsage === true,
        jsonToolName,
        dropped
    };
}

function emulatedJsonText(block: IrBlock): string {
    return block.type === "tool_use" ? stringifyToolArguments(block.input) : "";
}

/** Turns the emulated json tool call back into a plain JSON text answer. */
function unwrapJsonTool(
    response: IrResponse,
    jsonToolName: string | null
): IrResponse {
    if (!jsonToolName) return response;
    let converted = false;
    const content: IrBlock[] = [];
    for (const block of response.content) {
        if (block.type === "tool_use" && block.name === jsonToolName) {
            content.push({ type: "text", text: emulatedJsonText(block) });
            converted = true;
        } else {
            content.push(block);
        }
    }
    if (!converted) return response;
    const otherTools = content.some((b) => b.type === "tool_use");
    return {
        ...response,
        content,
        stopReason:
            response.stopReason === "tool_use" && !otherTools
                ? "end_turn"
                : response.stopReason
    };
}

export function translateResponseBody(args: {
    clientCapability: AiCapability;
    upstreamCapability: AiCapability;
    upstreamBody: unknown;
    ctx: ResponseContext;
    jsonToolName: string | null;
}): unknown {
    if (anthropicPlatformFor(args.clientCapability, args.upstreamCapability)) {
        return platformResponseBody(args.upstreamBody, args.ctx.requestedModel);
    }
    const response = unwrapJsonTool(
        getUpstreamAdapter(args.upstreamCapability).parseResponse(
            args.upstreamBody
        ),
        args.jsonToolName
    );
    return getClientAdapter(args.clientCapability).renderResponse(
        response,
        args.ctx
    );
}

type LiveBlock = {
    srcIndex: number;
    outIndex: number;
    kind: "text" | "thinking" | "tool";
    // Tool blocks: whether any argument text has been sent yet.
    sentArgs?: boolean;
    // The emulated json_schema tool, sent to the client as text.
    jsonTool?: boolean;
};

type PendingTool = {
    srcIndex: number;
    id: string;
    name: string;
    json: string;
    stopped: boolean;
};

/**
 * Turns a decoder's events into the order every encoder can rely on:
 * - exactly one `start`, first;
 * - blocks one at a time, numbered 0, 1, 2, ... in output order;
 * - text, thinking and tool arguments streamed live. One block is open at a
 *   time, so when a provider interleaves several tool calls (OpenAI sends
 *   argument pieces for calls by index), the first streams live and the
 *   others are held and sent whole once it ends;
 * - exactly one `finish`, carrying usage merged from every report, then `end`.
 */
export class StreamNormalizer {
    private started = false;
    private live: LiveBlock | null = null;
    private nextOut = 0;
    // Tool calls waiting for the live block to end, in arrival order.
    private pendingTools = new Map<number, PendingTool>();
    // Source blocks already closed on the output; late pieces are dropped.
    private closed = new Set<number>();
    private finish: {
        stopReason: IrStopReason;
        stopSequence?: string | null;
    } | null = null;
    private usage: IrUsage = emptyIrUsage();
    private emittedRealTool = false;
    private emittedJsonTool = false;
    private failed = false;

    constructor(private readonly jsonToolName: string | null = null) {}

    push(event: IrStreamEvent): IrStreamEvent[] {
        if (this.failed) return [];
        const out: IrStreamEvent[] = [];
        if (event.type !== "start" && event.type !== "error") {
            this.ensureStarted(out);
        }
        switch (event.type) {
            case "start":
                this.usage = mergeIrUsage(this.usage, event.usage);
                if (!this.started) {
                    this.started = true;
                    out.push({
                        type: "start",
                        id: event.id,
                        model: event.model,
                        usage: { ...this.usage }
                    });
                }
                break;
            case "block_start":
                this.blockStart(event.index, event.block, out);
                break;
            case "block_delta": {
                if (this.closed.has(event.index)) break;
                const pending = this.pendingTools.get(event.index);
                if (pending) {
                    if (event.delta.type === "tool_input") {
                        pending.json += event.delta.partialJson;
                    }
                    break;
                }
                const live = this.live;
                if (event.delta.type === "tool_input") {
                    if (
                        live?.kind === "tool" &&
                        live.srcIndex === event.index
                    ) {
                        this.sendToolArgs(live, event.delta.partialJson, out);
                    }
                    // else: arguments for a tool we never saw start.
                    break;
                }
                if (event.delta.type === "signature") {
                    if (live && live.srcIndex === event.index) {
                        out.push({ ...event, index: live.outIndex });
                    }
                    break;
                }
                const kind = event.delta.type === "text" ? "text" : "thinking";
                if (
                    !live ||
                    live.srcIndex !== event.index ||
                    live.kind !== kind
                ) {
                    this.closeLive(out);
                    this.openLive(event.index, kind, out);
                }
                out.push({ ...event, index: this.live!.outIndex });
                break;
            }
            case "block_stop": {
                const pending = this.pendingTools.get(event.index);
                if (pending) {
                    pending.stopped = true;
                } else if (this.live && this.live.srcIndex === event.index) {
                    this.closeLive(out);
                }
                break;
            }
            case "finish":
                this.usage = mergeIrUsage(this.usage, event.usage);
                if (!this.finish) {
                    this.finish = {
                        stopReason: event.stopReason,
                        stopSequence: event.stopSequence
                    };
                }
                break;
            case "usage":
                this.usage = mergeIrUsage(this.usage, event.usage);
                break;
            case "error":
                this.ensureStarted(out);
                this.closeLive(out, false);
                out.push(event);
                this.failed = true;
                break;
            case "end":
                break;
        }
        return out;
    }

    end(): IrStreamEvent[] {
        if (this.failed) return [];
        const out: IrStreamEvent[] = [];
        this.ensureStarted(out);
        // Closing the live block hands over to the next held tool call;
        // keep closing until none is left.
        this.closeLive(out);
        while (this.live) this.closeLive(out);
        let stopReason: IrStopReason =
            this.finish?.stopReason ??
            (this.emittedRealTool ? "tool_use" : "end_turn");
        if (
            stopReason === "tool_use" &&
            this.emittedJsonTool &&
            !this.emittedRealTool
        ) {
            stopReason = "end_turn";
        }
        out.push({
            type: "finish",
            stopReason,
            stopSequence: this.finish?.stopSequence ?? null,
            usage: { ...this.usage }
        });
        out.push({ type: "end" });
        return out;
    }

    /** Usage merged from every report so far. */
    get mergedUsage(): IrUsage {
        return this.usage;
    }

    private ensureStarted(out: IrStreamEvent[]) {
        if (!this.started) {
            this.started = true;
            out.push({ type: "start", usage: { ...this.usage } });
        }
    }

    private blockStart(
        srcIndex: number,
        block: IrStreamBlockStart,
        out: IrStreamEvent[]
    ) {
        if (this.closed.has(srcIndex)) return;
        switch (block.type) {
            case "tool_use": {
                const tool: PendingTool = {
                    srcIndex,
                    id: block.id,
                    name: block.name,
                    json: "",
                    stopped: false
                };
                if (this.live?.kind === "tool") {
                    // Another call is streaming; hold this one.
                    this.pendingTools.set(srcIndex, tool);
                } else {
                    this.closeLive(out);
                    this.openTool(tool, out);
                }
                break;
            }
            case "redacted_thinking": {
                this.closeLive(out);
                const index = this.nextOut++;
                out.push({ type: "block_start", index, block });
                out.push({ type: "block_stop", index });
                this.closed.add(srcIndex);
                break;
            }
            case "text":
            case "thinking":
                this.closeLive(out);
                this.openLive(srcIndex, block.type, out);
                break;
        }
    }

    private openLive(
        srcIndex: number,
        kind: "text" | "thinking",
        out: IrStreamEvent[]
    ) {
        const outIndex = this.nextOut++;
        this.live = { srcIndex, outIndex, kind };
        out.push({
            type: "block_start",
            index: outIndex,
            block: { type: kind }
        });
    }

    /** Opens a tool call as the live block, sending what's arrived so far. */
    private openTool(tool: PendingTool, out: IrStreamEvent[]) {
        const outIndex = this.nextOut++;
        const jsonTool =
            this.jsonToolName != null && tool.name === this.jsonToolName;
        const live: LiveBlock = {
            srcIndex: tool.srcIndex,
            outIndex,
            kind: "tool",
            jsonTool
        };
        this.live = live;
        if (jsonTool) {
            this.emittedJsonTool = true;
            out.push({
                type: "block_start",
                index: outIndex,
                block: { type: "text" }
            });
        } else {
            this.emittedRealTool = true;
            out.push({
                type: "block_start",
                index: outIndex,
                block: { type: "tool_use", id: tool.id, name: tool.name }
            });
        }
        if (tool.json) this.sendToolArgs(live, tool.json, out);
        if (tool.stopped) this.closeLive(out);
    }

    private sendToolArgs(live: LiveBlock, json: string, out: IrStreamEvent[]) {
        if (!json) return;
        live.sentArgs = true;
        out.push({
            type: "block_delta",
            index: live.outIndex,
            delta: live.jsonTool
                ? { type: "text", text: json }
                : { type: "tool_input", partialJson: json }
        });
    }

    /**
     * Ends the live block. A tool call that sent no arguments gets `{}` so
     * clients parse an object. Then the next held tool call, if any, takes
     * over: finished ones are sent whole, the first unfinished one goes live.
     */
    private closeLive(out: IrStreamEvent[], promote = true) {
        const live = this.live;
        if (!live) return;
        if (live.kind === "tool" && !live.sentArgs) {
            this.sendToolArgs(live, "{}", out);
        }
        out.push({ type: "block_stop", index: live.outIndex });
        this.closed.add(live.srcIndex);
        this.live = null;
        if (!promote) return;
        for (const [srcIndex, tool] of this.pendingTools) {
            this.pendingTools.delete(srcIndex);
            this.openTool(tool, out);
            if (this.live) break;
        }
    }
}

export type StreamTranslator = {
    contentType: string;
    push(chunk: Uint8Array): Array<string | Uint8Array>;
    end(): Array<string | Uint8Array>;
};

export function createStreamTranslator(args: {
    clientCapability: AiCapability;
    upstreamCapability: AiCapability;
    ctx: ResponseContext;
    jsonToolName: string | null;
}): StreamTranslator {
    const platform = anthropicPlatformFor(
        args.clientCapability,
        args.upstreamCapability
    );
    if (platform) {
        return createPlatformStreamTranslator(
            platform,
            args.ctx.requestedModel
        );
    }
    const decoder: StreamDecoder = getUpstreamAdapter(
        args.upstreamCapability
    ).createStreamDecoder();
    const encoder: StreamEncoder = getClientAdapter(
        args.clientCapability
    ).createStreamEncoder(args.ctx);
    const normalizer = new StreamNormalizer(args.jsonToolName);

    const encodeAll = (events: IrStreamEvent[]) => {
        const out: Array<string | Uint8Array> = [];
        for (const event of events) {
            for (const normalized of normalizer.push(event)) {
                const bytes = encoder.encode(normalized);
                if (bytes.length > 0) out.push(bytes);
            }
        }
        return out;
    };

    return {
        contentType: encoder.contentType,
        push(chunk) {
            let events: IrStreamEvent[];
            try {
                events = decoder.push(chunk);
            } catch (error) {
                events = [
                    {
                        type: "error",
                        message:
                            error instanceof Error
                                ? error.message
                                : "Failed to read provider stream"
                    }
                ];
            }
            return encodeAll(events);
        },
        end() {
            let events: IrStreamEvent[] = [];
            try {
                events = decoder.end();
            } catch {
                // nothing more to read
            }
            const out = encodeAll(events);
            for (const normalized of normalizer.end()) {
                const bytes = encoder.encode(normalized);
                if (bytes.length > 0) out.push(bytes);
            }
            return out;
        }
    };
}

function statusToKind(status: number): AiCapabilityErrorKind {
    if (status === 400 || status === 413 || status === 422) {
        return "invalid_request";
    }
    if (status === 401) return "authentication";
    if (status === 403) return "permission";
    if (status === 404) return "not_found";
    if (status === 429) return "rate_limit";
    return "internal";
}

/**
 * Pulls a human-readable message out of a provider error body, whatever its
 * format (OpenAI/Anthropic `error.message`, Google `error.message`, Bedrock
 * `message`/`Message`, or plain text).
 */
export function upstreamErrorMessage(status: number, text: string): string {
    let parsed: unknown = null;
    try {
        parsed = JSON.parse(text);
    } catch {
        // not JSON
    }
    if (Array.isArray(parsed)) parsed = parsed[0];
    if (isRecord(parsed)) {
        const error = parsed.error;
        if (isRecord(error) && typeof error.message === "string") {
            return error.message;
        }
        if (typeof error === "string") return error;
        if (typeof parsed.message === "string") return parsed.message;
        if (typeof parsed.Message === "string") return parsed.Message;
        if (typeof parsed.detail === "string") return parsed.detail;
    }
    const trimmed = text.trim();
    if (trimmed && trimmed.length < 1000 && !trimmed.startsWith("<")) {
        return trimmed;
    }
    return `Provider returned HTTP ${status}`;
}

export function upstreamErrorKind(status: number): AiCapabilityErrorKind {
    return statusToKind(status);
}

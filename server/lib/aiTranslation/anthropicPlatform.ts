import type { AiCapability } from "@server/lib/aiCapabilities";
import {
    EventStreamDecoder,
    eventStreamError
} from "@server/lib/aiTranslation/awsEventStream";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
import {
    TranslationError,
    type ClientRequestInput,
    type RenderRequestContext,
    type RenderedRequest
} from "@server/lib/aiTranslation/types";
import { isRecord } from "@server/lib/aiTranslation/util";
import {
    claudeSupportsBedrockCacheTtl,
    claudeSupportsEffort
} from "@server/lib/aiTranslation/modelFamily";
import { CLAUDE_EFFORT_BETA } from "@server/lib/aiTranslation/claudeThinking";

// Bedrock InvokeModel and Vertex AI rawPredict take Anthropic's own Messages
// body for Claude. So an Anthropic Messages client (Claude Code, the
// Anthropic SDKs) sent to them only needs its outer wrapper rewritten -
// version, model and stream move into the path - and the rest of the body
// goes through untouched: prompt caching, citations, server tools and
// anything newer than the gateway are kept, which converting through the IR
// would lose.

export type AnthropicPlatform = "bedrock" | "vertex";

const BEDROCK_ANTHROPIC_VERSION = "bedrock-2023-05-31";
const VERTEX_ANTHROPIC_VERSION = "vertex-2023-10-16";

/** The platform when an Anthropic Messages request can go through natively. */
export function anthropicPlatformFor(
    clientCapability: AiCapability,
    upstreamCapability: AiCapability
): AnthropicPlatform | null {
    if (clientCapability !== "anthropic_messages") return null;
    if (upstreamCapability === "bedrock_model_invoke") return "bedrock";
    if (upstreamCapability === "google_raw_predict") return "vertex";
    return null;
}

// Top-level body fields Bedrock InvokeModel accepts for Claude (LiteLLM's
// BEDROCK_INVOKE_ALLOWED_TOP_LEVEL_FIELDS). Others (`model`, `stream`,
// `service_tier`, `container`, `mcp_servers`, top-level `cache_control`,
// ...) are dropped and reported. Vertex has no such list: like LiteLLM,
// only `model` is removed there.
const BEDROCK_FIELDS = new Set([
    "anthropic_version",
    "anthropic_beta",
    "max_tokens",
    "messages",
    "system",
    "stop_sequences",
    "temperature",
    "top_p",
    "top_k",
    "tools",
    "tool_choice",
    "thinking",
    "metadata",
    "output_config",
    "safeguards",
    "context_management",
    "compaction"
]);

// context_management edits Bedrock accepts.
const BEDROCK_CONTEXT_EDITS = new Set([
    "compact_20260112",
    "clear_tool_uses_20250919"
]);

// Beta flags per platform, from LiteLLM's anthropic_beta_headers_config.json:
// client flag -> flag the platform takes (some are renamed). Flags not
// listed are left out. Vertex takes most in the body, and some only as a
// header.
const BEDROCK_BETAS: Record<string, string> = {
    "advanced-tool-use-2025-11-20": "tool-search-tool-2025-10-19",
    "compact-2026-01-12": "compact-2026-01-12",
    "compact-2026-09-04": "compact-2026-09-04",
    "computer-use-2025-01-24": "computer-use-2025-01-24",
    "computer-use-2025-11-24": "computer-use-2025-11-24",
    "context-1m-2025-08-07": "context-1m-2025-08-07",
    "context-management-2025-06-27": "context-management-2025-06-27",
    "dangerous-tool-use-2026-09-03": "dangerous-tool-use-2026-09-03",
    "effort-2025-11-24": "effort-2025-11-24",
    "fine-grained-tool-streaming-2025-05-14":
        "fine-grained-tool-streaming-2025-05-14",
    "server-side-fallback-2026-06-01": "server-side-fallback-2026-06-01",
    "thinking-binding-controls-2026-08-01":
        "thinking-binding-controls-2026-08-01",
    "tool-search-tool-2025-10-19": "tool-search-tool-2025-10-19",
    "mid-conversation-output-config-2026-07-01":
        "mid-conversation-output-config-2026-07-01",
    "thinking-display-updates-2026-08-18":
        "thinking-display-updates-2026-08-18",
    "mid-conversation-tool-changes-2026-07-01":
        "mid-conversation-tool-changes-2026-07-01",
    "inline-tools-2026-09-15": "inline-tools-2026-09-15"
};

const VERTEX_BETAS: Record<string, string> = {
    "advanced-tool-use-2025-11-20": "tool-search-tool-2025-10-19",
    "compact-2026-01-12": "compact-2026-01-12",
    "computer-use-2025-01-24": "computer-use-2025-01-24",
    "computer-use-2025-11-24": "computer-use-2025-11-24",
    "context-1m-2025-08-07": "context-1m-2025-08-07",
    "context-management-2025-06-27": "context-management-2025-06-27",
    "dangerous-tool-use-2026-09-03": "dangerous-tool-use-2026-09-03",
    "effort-2025-11-24": "effort-2025-11-24",
    "fine-grained-tool-streaming-2025-05-14":
        "fine-grained-tool-streaming-2025-05-14",
    "interleaved-thinking-2025-05-14": "interleaved-thinking-2025-05-14",
    "output-128k-2025-02-19": "output-128k-2025-02-19",
    "per-turn-control-2026-07-01": "per-turn-control-2026-07-01",
    "structured-outputs-2025-11-13": "structured-outputs-2025-11-13",
    "thinking-binding-controls-2026-08-01":
        "thinking-binding-controls-2026-08-01",
    "thinking-display-updates-2026-08-18":
        "thinking-display-updates-2026-08-18",
    "token-efficient-tools-2025-02-19": "token-efficient-tools-2025-02-19",
    "tool-search-tool-2025-10-19": "tool-search-tool-2025-10-19",
    "web-search-2025-03-05": "web-search-2025-03-05",
    "inline-tools-2026-09-15": "inline-tools-2026-09-15",
    "claude-code-20250219": "claude-code-20250219",
    "fallback-credit-2026-06-01": "fallback-credit-2026-06-01",
    "fallback-credit-2026-07-01": "fallback-credit-2026-07-01",
    "mid-conversation-output-config-2026-07-01":
        "mid-conversation-output-config-2026-07-01",
    "mid-conversation-system-clear-at-2026-08-21":
        "mid-conversation-system-clear-at-2026-08-21",
    "mid-conversation-tool-changes-2026-07-01":
        "mid-conversation-tool-changes-2026-07-01",
    "model-context-window-exceeded-2025-08-26":
        "model-context-window-exceeded-2025-08-26",
    "pdfs-2024-09-25": "pdfs-2024-09-25",
    "server-side-fallback-2026-06-01": "server-side-fallback-2026-06-01",
    "task-budgets-2026-03-13": "task-budgets-2026-03-13",
    "thinking-token-count-2026-05-13": "thinking-token-count-2026-05-13",
    "token-counting-2024-11-01": "token-counting-2024-11-01",
    "tool-examples-2025-10-29": "tool-examples-2025-10-29",
    "afk-mode-2026-01-31": "afk-mode-2026-01-31",
    "structured-outputs-2025-12-15": "structured-outputs-2025-12-15"
};

const VERTEX_HEADER_ONLY_BETAS = new Set([
    "ce-plugins-2026-09-01",
    "ce-user-management-2026-07-13",
    "compact-2026-09-04",
    "dreaming-2026-04-21",
    "experimental-claude-tag-2026-10-21",
    "extended-cache-ttl-2025-04-11",
    "inline-tools-2026-09-15",
    "managed-agents-2026-04-01",
    "mcp-tunnels-2026-06-22",
    "oauth-2025-04-20",
    "prompt-caching-2024-07-31",
    "prompt-caching-scope-2026-01-05",
    "redact-thinking-2026-02-12",
    "spend-limit-reads-2026-09-26",
    "telemetry-destinations-2026-08-11",
    "user-profiles-2026-03-24",
    "user-profiles-2026-08-18",
    "user-profiles-2026-09-04"
]);

function betaMapFromList(list: string[]): Record<string, string> {
    return Object.fromEntries(list.map((b) => [b, b]));
}

/** Allowed beta flags per platform: built-in tables, or a config override. */
export function platformBetaMap(
    platform: AnthropicPlatform,
    override?: string[]
): Record<string, string> {
    if (override) return betaMapFromList(override);
    if (platform === "bedrock") return BEDROCK_BETAS;
    return {
        ...VERTEX_BETAS,
        ...betaMapFromList([...VERTEX_HEADER_ONLY_BETAS])
    };
}

function headerValues(value: unknown): string[] {
    const raw = Array.isArray(value) ? value.join(",") : value;
    if (typeof raw !== "string") return [];
    return raw
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
}

/**
 * Bedrock cache_control: `scope` is removed, and `ttl` is kept only for
 * models that take one (Claude 4.5+) and only as "5m" or "1h".
 */
function bedrockCacheControl(value: unknown, allowTtl: boolean): unknown {
    if (Array.isArray(value)) {
        return value.map((v) => bedrockCacheControl(v, allowTtl));
    }
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
        if (key === "cache_control" && isRecord(inner)) {
            const { scope, ttl, ...rest } = inner;
            void scope;
            out[key] = {
                ...rest,
                ...(allowTtl && (ttl === "5m" || ttl === "1h") ? { ttl } : {})
            };
        } else {
            out[key] = bedrockCacheControl(inner, allowTtl);
        }
    }
    return out;
}

export type PlatformRequest = {
    rendered: RenderedRequest;
    stream: boolean;
    // Body fields left out; these count as unsupported parameters.
    dropped: string[];
    // Beta features left out; informational only, never a reason to reject.
    droppedBetas: string[];
};

export function renderAnthropicPlatformRequest(args: {
    platform: AnthropicPlatform;
    input: ClientRequestInput;
    ctx: RenderRequestContext;
    // Allowed beta flags (client flag -> platform flag).
    betaMap: Record<string, string>;
}): PlatformRequest {
    const { platform, input, ctx } = args;
    const model = ctx.upstreamModel;
    const body = input.body;
    if (!isRecord(body)) {
        throw new TranslationError("Request body must be a JSON object");
    }
    if (!Array.isArray(body.messages)) {
        throw new TranslationError("messages: field required");
    }
    const stream = body.stream === true;
    const dropped: string[] = [];
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
        if (key === "model" || key === "anthropic_version") continue;
        if (platform === "bedrock" && !BEDROCK_FIELDS.has(key)) {
            if (key !== "stream") dropped.push(key);
            continue;
        }
        out[key] = value;
    }
    out.anthropic_version =
        platform === "bedrock"
            ? BEDROCK_ANTHROPIC_VERSION
            : VERTEX_ANTHROPIC_VERSION;
    if (out.max_tokens === undefined) out.max_tokens = ctx.defaultMaxTokens;

    // Structured output: the older top-level `output_format` moves into
    // `output_config.format`, which both platforms take.
    if (isRecord(body.output_format)) {
        delete out.output_format;
        const config = isRecord(out.output_config) ? out.output_config : {};
        out.output_config = { ...config, format: body.output_format };
        const i = dropped.indexOf("output_format");
        if (i !== -1) dropped.splice(i, 1);
    }

    // Effort only on models that take it; the effort beta goes with it.
    const requestedBetas = headerValues(input.headers?.["anthropic-beta"]);
    if (isRecord(out.output_config) && out.output_config.effort !== undefined) {
        if (claudeSupportsEffort(model)) {
            requestedBetas.push(CLAUDE_EFFORT_BETA);
        } else {
            const { effort, ...rest } = out.output_config;
            void effort;
            out.output_config = rest;
            if (Object.keys(rest).length === 0) delete out.output_config;
        }
    }

    if (platform === "bedrock") {
        out.messages = bedrockCacheControl(
            out.messages,
            claudeSupportsBedrockCacheTtl(model)
        );
        for (const key of ["system", "tools"] as const) {
            if (out[key] !== undefined) {
                out[key] = bedrockCacheControl(
                    out[key],
                    claudeSupportsBedrockCacheTtl(model)
                );
            }
        }
        // Tools: `eager_input_streaming` becomes the fine-grained tool
        // streaming beta.
        if (Array.isArray(out.tools)) {
            out.tools = out.tools.map((tool) => {
                if (!isRecord(tool) || !("eager_input_streaming" in tool)) {
                    return tool;
                }
                const { eager_input_streaming, ...rest } = tool;
                if (eager_input_streaming === true) {
                    requestedBetas.push(
                        "fine-grained-tool-streaming-2025-05-14"
                    );
                }
                return rest;
            });
        }
        if (isRecord(out.context_management)) {
            const edits = Array.isArray(out.context_management.edits)
                ? out.context_management.edits
                : [];
            const kept = edits.filter(
                (e) =>
                    isRecord(e) &&
                    typeof e.type === "string" &&
                    BEDROCK_CONTEXT_EDITS.has(e.type)
            );
            for (const e of edits) {
                if (!kept.includes(e) && isRecord(e)) {
                    dropped.push(`context_management.edits.${String(e.type)}`);
                }
            }
            if (kept.length > 0) {
                out.context_management = {
                    ...out.context_management,
                    edits: kept
                };
            } else {
                delete out.context_management;
            }
        }
    }

    const betas: string[] = [];
    const droppedBetas: string[] = [];
    for (const beta of new Set(requestedBetas)) {
        const mapped = args.betaMap[beta];
        if (mapped) {
            if (!betas.includes(mapped)) betas.push(mapped);
        } else {
            droppedBetas.push(beta);
        }
    }

    const headers: Record<string, string> = {};
    let path: string;
    if (platform === "bedrock") {
        // Server-side compaction and the dangerous-tool-use flag need their
        // companions (LiteLLM).
        if (
            out.compaction !== undefined &&
            !betas.includes("compact-2026-09-04")
        ) {
            delete out.compaction;
            dropped.push("compaction");
        }
        const dangerous = betas.indexOf("dangerous-tool-use-2026-09-03");
        if (dangerous !== -1 && out.safeguards === undefined) {
            betas.splice(dangerous, 1);
            droppedBetas.push("dangerous-tool-use-2026-09-03");
        }
        // Bedrock takes beta flags in the body.
        if (betas.length > 0) out.anthropic_beta = betas;
        else delete out.anthropic_beta;
        path = `/model/${encodeURIComponent(model)}/${stream ? "invoke-with-response-stream" : "invoke"}`;
    } else {
        if (!ctx.vertex) {
            throw new TranslationError(
                "This Vertex AI provider has no project configured. Include /v1/projects/<project>/locations/<location> in its upstream URL or use a service account credential.",
                500,
                "internal"
            );
        }
        // Vertex takes most beta flags in the body, some only as a header.
        const bodyBetas = betas.filter((b) => !VERTEX_HEADER_ONLY_BETAS.has(b));
        const headerBetas = betas.filter((b) =>
            VERTEX_HEADER_ONLY_BETAS.has(b)
        );
        if (bodyBetas.length > 0) out.anthropic_beta = bodyBetas;
        if (headerBetas.length > 0) {
            headers["anthropic-beta"] = headerBetas.join(",");
        }
        const { project, location } = ctx.vertex;
        path = `/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/anthropic/models/${encodeURIComponent(model)}:${stream ? "streamRawPredict" : "rawPredict"}`;
    }
    return {
        rendered: { path, body: out, headers, dropped },
        stream,
        dropped,
        droppedBetas
    };
}

/** A platform's non-streaming answer is already an Anthropic message. */
export function platformResponseBody(
    body: unknown,
    requestedModel: string
): unknown {
    return isRecord(body) && typeof body.model === "string"
        ? { ...body, model: requestedModel }
        : body;
}

export type PlatformStreamTranslator = {
    contentType: string;
    push(chunk: Uint8Array): string[];
    end(): string[];
};

function anthropicEventFrame(
    event: Record<string, unknown>,
    requestedModel: string
): string {
    if (event.type === "message_start" && isRecord(event.message)) {
        event = {
            ...event,
            message: { ...event.message, model: requestedModel }
        };
    }
    return sseFrame(
        event,
        typeof event.type === "string" ? event.type : undefined
    );
}

function errorFrame(message: string): string {
    return sseFrame(
        { type: "error", error: { type: "api_error", message } },
        "error"
    );
}

/**
 * The platform's stream as Anthropic SSE: Vertex already streams Anthropic
 * SSE; Bedrock wraps each Anthropic event in an AWS event-stream message.
 */
export function createPlatformStreamTranslator(
    platform: AnthropicPlatform,
    requestedModel: string
): PlatformStreamTranslator {
    if (platform === "vertex") {
        const parser = new SseParser();
        const frames = (messages: ReturnType<SseParser["push"]>) => {
            const out: string[] = [];
            for (const message of messages) {
                try {
                    const event = JSON.parse(message.data);
                    if (isRecord(event)) {
                        out.push(anthropicEventFrame(event, requestedModel));
                    }
                } catch {
                    // keep-alives and anything unparsable
                }
            }
            return out;
        };
        const textDecoder = new TextDecoder();
        return {
            contentType: "text/event-stream",
            push: (chunk) =>
                frames(
                    parser.push(textDecoder.decode(chunk, { stream: true }))
                ),
            end: () => frames(parser.end())
        };
    }

    const decoder = new EventStreamDecoder();
    let failed = false;
    return {
        contentType: "text/event-stream",
        push(chunk) {
            if (failed) return [];
            const out: string[] = [];
            let messages;
            try {
                messages = decoder.push(chunk);
            } catch (error) {
                failed = true;
                return [
                    errorFrame(
                        error instanceof Error
                            ? error.message
                            : "Failed to read provider stream"
                    )
                ];
            }
            for (const message of messages) {
                const error = eventStreamError(message);
                if (error) {
                    out.push(errorFrame(error.message));
                    failed = true;
                    break;
                }
                try {
                    const payload = JSON.parse(
                        Buffer.from(message.payload).toString("utf8")
                    );
                    if (typeof payload?.bytes !== "string") continue;
                    const event = JSON.parse(
                        Buffer.from(payload.bytes, "base64").toString("utf8")
                    );
                    if (isRecord(event)) {
                        out.push(anthropicEventFrame(event, requestedModel));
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

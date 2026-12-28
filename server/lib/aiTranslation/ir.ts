// Intermediate representation (IR) the AI gateway translates every API
// format through: client format -> IR -> provider format, and back for the
// response. N formats need N adapters instead of N x N pairwise converters.
//
// The IR is block-based (like Anthropic Messages and the OpenAI Responses
// API) because that is a superset of chat-style string content: converting
// chat into blocks loses nothing, and only the reverse direction can be lossy.

export type IrImageSource =
    | { kind: "base64"; mediaType: string; data: string }
    | { kind: "url"; url: string };

// A prompt-cache breakpoint: the provider may cache the prompt up to and
// including the block (or tool) that carries it. Anthropic's `cache_control`
// and Bedrock Converse's `cachePoint` map onto this; formats with automatic
// caching (OpenAI, Gemini) drop it.
export type IrCache = { ttl?: "5m" | "1h" };

export type IrTextBlock = { type: "text"; text: string; cache?: IrCache };

export type IrImageBlock = {
    type: "image";
    source: IrImageSource;
    cache?: IrCache;
};

// PDFs and other documents. Only some formats can carry them.
export type IrDocumentBlock = {
    type: "document";
    source: IrImageSource;
    filename?: string;
    cache?: IrCache;
};

export type IrToolUseBlock = {
    type: "tool_use";
    id: string;
    name: string;
    // Parsed arguments object. Adapters whose wire format carries arguments
    // as a JSON string parse it here and stringify it again on the way out.
    input: Record<string, unknown>;
    cache?: IrCache;
};

export type IrToolResultBlock = {
    type: "tool_result";
    toolUseId: string;
    // Name of the tool that was called, when known. Gemini needs it on the
    // function response; the others identify the call by id only.
    name?: string;
    content: Array<IrTextBlock | IrImageBlock | IrDocumentBlock>;
    isError?: boolean;
    cache?: IrCache;
};

export type IrThinkingBlock = {
    type: "thinking";
    text: string;
    // Provider signature proving the thinking is unmodified (Anthropic).
    // Only meaningful when sent back to the provider that produced it.
    signature?: string;
};

export type IrRedactedThinkingBlock = {
    type: "redacted_thinking";
    data: string;
};

export type IrBlock =
    | IrTextBlock
    | IrImageBlock
    | IrDocumentBlock
    | IrToolUseBlock
    | IrToolResultBlock
    | IrThinkingBlock
    | IrRedactedThinkingBlock;

export type IrRole = "user" | "assistant";

export type IrMessage = { role: IrRole; content: IrBlock[] };

export type IrTool = {
    name: string;
    description?: string;
    // JSON Schema for the arguments object.
    inputSchema: Record<string, unknown>;
    cache?: IrCache;
};

export type IrToolChoice =
    | { type: "auto" }
    | { type: "none" }
    | { type: "required" }
    | { type: "tool"; name: string };

export type IrResponseFormat =
    | { type: "text" }
    | { type: "json_object" }
    | {
          type: "json_schema";
          name: string;
          schema: Record<string, unknown>;
          strict?: boolean;
          description?: string;
      };

export type IrReasoningEffort =
    | "minimal"
    | "low"
    | "medium"
    | "high"
    // Above high: Anthropic's effort levels on newer Claude models (and
    // OpenAI's xhigh). Formats that stop at high get high.
    | "xhigh"
    | "max";

export type IrReasoning = {
    enabled: boolean;
    effort?: IrReasoningEffort;
    budgetTokens?: number;
};

export type IrRequest = {
    model: string;
    // System / developer instructions, as text blocks.
    system: IrTextBlock[];
    // Conversation in order. Tool results always sit in "user" messages
    // (Anthropic convention); adapters for formats with a separate tool
    // role split them back out.
    messages: IrMessage[];
    tools?: IrTool[];
    toolChoice?: IrToolChoice;
    parallelToolCalls?: boolean;
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    topK?: number;
    stop?: string[];
    seed?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    responseFormat?: IrResponseFormat;
    reasoning?: IrReasoning;
    stream: boolean;
    // OpenAI Chat `stream_options.include_usage`: whether an OpenAI Chat
    // client wants the usage-only chunk at the end of a stream.
    streamIncludeUsage?: boolean;
    user?: string;
    // Client fields the IR can't represent. Combined with what the provider
    // adapter drops, these decide drop-vs-reject (dropUnsupportedParams).
    ignoredParams: string[];
};

export type IrStopReason =
    | "end_turn"
    | "max_tokens"
    | "tool_use"
    | "stop_sequence"
    | "content_filter"
    | "refusal"
    | "pause_turn";

export type IrUsage = {
    // Input tokens NOT served from or written to the cache.
    inputTokens: number;
    // Output tokens, including reasoning tokens.
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    // Subset of outputTokens spent on reasoning, when reported.
    reasoningTokens: number;
};

export type IrResponse = {
    id: string;
    model: string;
    content: IrBlock[];
    stopReason: IrStopReason;
    stopSequence?: string | null;
    usage: IrUsage;
};

export type IrStreamBlockStart =
    | { type: "text" }
    | { type: "thinking" }
    | { type: "redacted_thinking"; data: string }
    | { type: "tool_use"; id: string; name: string };

export type IrStreamDelta =
    | { type: "text"; text: string }
    | { type: "thinking"; text: string }
    | { type: "signature"; signature: string }
    // A fragment of the tool call's arguments JSON. Fragments concatenate
    // into the full JSON text.
    | { type: "tool_input"; partialJson: string };

// Stream events. Decoders emit these in whatever order their wire format
// implies; translate.ts normalizes them (one start, sequential blocks with
// fresh indices, tool calls emitted whole, a single finish with merged
// usage, one end) before an encoder sees them.
export type IrStreamEvent =
    | { type: "start"; id?: string; model?: string; usage?: Partial<IrUsage> }
    | { type: "block_start"; index: number; block: IrStreamBlockStart }
    | { type: "block_delta"; index: number; delta: IrStreamDelta }
    | { type: "block_stop"; index: number }
    | {
          type: "finish";
          stopReason: IrStopReason;
          stopSequence?: string | null;
          usage?: Partial<IrUsage>;
      }
    | { type: "usage"; usage: Partial<IrUsage> }
    | { type: "error"; message: string; status?: number }
    | { type: "end" };

export function emptyIrUsage(): IrUsage {
    return {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0
    };
}

/** Later reports win field by field; missing fields keep earlier values. */
export function mergeIrUsage(
    base: IrUsage,
    update: Partial<IrUsage> | undefined
): IrUsage {
    if (!update) {
        return base;
    }
    const out = { ...base };
    for (const key of Object.keys(out) as Array<keyof IrUsage>) {
        const v = update[key];
        if (typeof v === "number" && Number.isFinite(v)) {
            out[key] = v;
        }
    }
    return out;
}

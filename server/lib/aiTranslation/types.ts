import type { AiCapabilityErrorKind } from "@server/lib/aiGatewayAuthError";
import type {
    IrRequest,
    IrResponse,
    IrStreamEvent
} from "@server/lib/aiTranslation/ir";

/**
 * A request the gateway can't translate as asked: an unsupported field with
 * dropUnsupportedParams off, a malformed body, a feature with no equivalent.
 * Rendered to the client in its own error format with this status.
 */
export class TranslationError extends Error {
    constructor(
        message: string,
        readonly status: number = 400,
        readonly kind: AiCapabilityErrorKind = "invalid_request"
    ) {
        super(message);
        this.name = "TranslationError";
    }
}

export type ClientRequestInput = {
    body: any;
    // Express route params (e.g. `model` for path-model formats).
    params: Record<string, string>;
    // Request path including the query string.
    path: string;
    // The client's request headers (e.g. `anthropic-beta`).
    headers?: Record<string, string | string[] | undefined>;
};

export type RenderRequestContext = {
    // Model id to send to the provider (after aliasing).
    upstreamModel: string;
    // The provider's type (openai, anthropic, custom, ...), for formats
    // whose dialect differs between vendors.
    providerType: string;
    // Used when the provider format requires max tokens and the client
    // didn't send one (catalog output limit, else a safe default).
    defaultMaxTokens: number;
    // Vertex AI project/location, for formats whose path needs them.
    vertex?: { project: string; location: string };
    // What the model catalog says the model supports. null (or absent)
    // means unknown, and adapters fall back to guessing from the model id.
    modelCapabilities?: { reasoning: boolean | null };
};

export type RenderedRequest = {
    // Path (and query) to append to the provider's upstream URL.
    path: string;
    body: unknown;
    // Extra headers the provider format needs (e.g. anthropic-version).
    headers: Record<string, string>;
    // IR fields this format can't carry and left out.
    dropped: string[];
};

export type ResponseContext = {
    // The model id the client asked for, echoed back in responses.
    requestedModel: string;
    // OpenAI Chat `stream_options.include_usage` from the client.
    includeUsage: boolean;
    // The client's request path including the query string (Gemini picks
    // SSE vs JSON-array streaming from `alt=sse`).
    clientPath: string;
};

export type StreamDecoder = {
    push(chunk: Uint8Array): IrStreamEvent[];
    end(): IrStreamEvent[];
};

export type StreamEncoder = {
    contentType: string;
    // Receives normalized events (see translate.ts) and returns the bytes to
    // send to the client for each.
    encode(event: IrStreamEvent): string | Uint8Array;
};

// Client side: parse what the client sent, answer in its format.
export type ClientAdapter = {
    parseRequest(input: ClientRequestInput): IrRequest;
    renderResponse(response: IrResponse, ctx: ResponseContext): unknown;
    createStreamEncoder(ctx: ResponseContext): StreamEncoder;
};

// Provider side: build the provider request, read its answer.
export type UpstreamAdapter = {
    renderRequest(
        request: IrRequest,
        ctx: RenderRequestContext
    ): RenderedRequest;
    parseResponse(body: any): IrResponse;
    createStreamDecoder(): StreamDecoder;
};

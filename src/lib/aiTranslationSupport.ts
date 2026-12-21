import type { AiCapability } from "@app/lib/aiCapabilities";

// Which API formats the AI gateway can translate between. Shared by the
// gateway (server/lib/aiTranslation) and the dashboard, which shows each
// attached provider's "reachable from" formats on an inference resource.

// Client-side formats the gateway can parse and answer in when the selected
// provider doesn't speak them natively.
export const TRANSLATABLE_CLIENT_CAPABILITIES = [
    "openai_chat",
    "openai_responses",
    "anthropic_messages",
    "gemini_generate_content",
    "google_generate_content",
    "bedrock_converse"
] as const satisfies readonly AiCapability[];

// Provider-side formats the gateway can translate a request into.
export const TRANSLATABLE_UPSTREAM_CAPABILITIES = [
    ...TRANSLATABLE_CLIENT_CAPABILITIES,
    "google_raw_predict",
    "bedrock_model_invoke"
] as const satisfies readonly AiCapability[];

// Provider-side formats whose body depends on the model's publisher. The
// gateway only translates into these for Anthropic (Claude) models, whose
// Vertex rawPredict / Bedrock InvokeModel body is the Anthropic Messages body.
export const ANTHROPIC_MODEL_ONLY_UPSTREAM_CAPABILITIES = [
    "google_raw_predict",
    "bedrock_model_invoke"
] as const satisfies readonly AiCapability[];

export function isTranslatableClientCapability(
    capability: AiCapability
): boolean {
    return (TRANSLATABLE_CLIENT_CAPABILITIES as readonly string[]).includes(
        capability
    );
}

export function isTranslatableUpstreamCapability(
    capability: AiCapability
): boolean {
    return (TRANSLATABLE_UPSTREAM_CAPABILITIES as readonly string[]).includes(
        capability
    );
}

/**
 * Whether a model id names an Anthropic model, for the provider-side formats
 * that only carry Anthropic bodies. Matches plain ids (`claude-sonnet-4-5`),
 * Bedrock ids (`anthropic.claude-…`, `us.anthropic.claude-…`) and Vertex ids
 * (`claude-…@20250929`).
 */
export function isAnthropicModelId(model: string | undefined | null): boolean {
    if (!model) {
        return false;
    }
    const lower = model.toLowerCase();
    return lower.includes("claude") || lower.includes("anthropic.");
}

// Order in which a provider's native formats are tried when translating a
// request in the given client format. Same-family formats first, since they
// lose the least (Anthropic Messages -> Bedrock InvokeModel is the same body).
// For other clients OpenAI Responses comes before Chat Completions: it is
// OpenAI's current API, and newer models (gpt-5.1+) reject function tools
// with reasoning on Chat Completions.
const UPSTREAM_PREFERENCE: Record<string, AiCapability[]> = {
    anthropic_messages: [
        "anthropic_messages",
        "bedrock_model_invoke",
        "google_raw_predict",
        "openai_responses",
        "openai_chat",
        "bedrock_converse",
        "gemini_generate_content",
        "google_generate_content"
    ],
    openai_chat: [
        "openai_chat",
        "openai_responses",
        "anthropic_messages",
        "bedrock_model_invoke",
        "google_raw_predict",
        "bedrock_converse",
        "gemini_generate_content",
        "google_generate_content"
    ],
    openai_responses: [
        "openai_responses",
        "openai_chat",
        "anthropic_messages",
        "bedrock_model_invoke",
        "google_raw_predict",
        "bedrock_converse",
        "gemini_generate_content",
        "google_generate_content"
    ],
    gemini_generate_content: [
        "gemini_generate_content",
        "google_generate_content",
        "openai_responses",
        "openai_chat",
        "anthropic_messages",
        "bedrock_model_invoke",
        "google_raw_predict",
        "bedrock_converse"
    ],
    google_generate_content: [
        "google_generate_content",
        "gemini_generate_content",
        "openai_responses",
        "openai_chat",
        "anthropic_messages",
        "bedrock_model_invoke",
        "google_raw_predict",
        "bedrock_converse"
    ],
    bedrock_converse: [
        "bedrock_converse",
        "bedrock_model_invoke",
        "anthropic_messages",
        "openai_responses",
        "openai_chat",
        "google_raw_predict",
        "gemini_generate_content",
        "google_generate_content"
    ]
};

/**
 * Picks the provider-side format to translate a client request into, from
 * the provider's native capabilities. Returns null when none can serve it.
 * `model` is the upstream model id: provider-side formats that only carry
 * Anthropic bodies are skipped for other models. When `model` is unknown
 * (dashboard summaries), those formats are assumed usable.
 */
export function pickUpstreamCapability(
    clientCapability: AiCapability,
    providerCapabilities: readonly AiCapability[],
    model?: string | null
): AiCapability | null {
    const order = UPSTREAM_PREFERENCE[clientCapability];
    if (!order) {
        return null;
    }
    for (const candidate of order) {
        if (!providerCapabilities.includes(candidate)) {
            continue;
        }
        if (
            model !== undefined &&
            (
                ANTHROPIC_MODEL_ONLY_UPSTREAM_CAPABILITIES as readonly string[]
            ).includes(candidate) &&
            !isAnthropicModelId(model)
        ) {
            continue;
        }
        return candidate;
    }
    return null;
}

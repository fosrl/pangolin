// OpenAI's newer models refuse function tools together with reasoning on
// Chat Completions ("Function tools with reasoning_effort are not supported
// for <model> in /v1/chat/completions. To use function tools, use
// /v1/responses or set reasoning_effort to 'none'"). Like LiteLLM's
// responses bridge, the gateway then sends the Chat Completions request to
// the provider's Responses API instead and translates the answer back, so
// the client never sees the error.
//
// Boundaries follow LiteLLM (litellm/responses/bridge_check.py): GPT-5.4+
// when the request sets a reasoning effort other than "none"; GPT-5.6+ also
// when it sets none at all, since those models reason by default.

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The GPT version of an OpenAI model id, e.g. gpt-5.4-mini -> [5, 4]. */
export function gptVersion(model: string): [number, number] | null {
    const m = /(?:^|[/:])gpt-(\d+)(?:\.(\d+))?/i.exec(model);
    if (!m) return null;
    return [Number(m[1]), m[2] ? Number(m[2]) : 0];
}

function atLeast(v: [number, number], major: number, minor: number): boolean {
    return v[0] > major || (v[0] === major && v[1] >= minor);
}

/**
 * Whether an OpenAI Chat Completions request must go to the Responses API
 * because the model rejects function tools with reasoning on Chat
 * Completions.
 */
export function chatNeedsResponsesBridge(
    model: string,
    body: unknown
): boolean {
    if (!isRecord(body)) return false;
    const version = gptVersion(model);
    if (!version || !atLeast(version, 5, 4)) return false;
    // Chat-tuned variants (gpt-5.x-chat-latest) don't reason.
    if (/-chat(-|$)/i.test(model)) return false;
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const hasFunctionTool = tools.some(
        (t) => isRecord(t) && (t.type === undefined || t.type === "function")
    );
    if (!hasFunctionTool) return false;
    const effort = body.reasoning_effort;
    if (effort === "none") return false;
    if (effort !== undefined && effort !== null) return true;
    return atLeast(version, 5, 6);
}

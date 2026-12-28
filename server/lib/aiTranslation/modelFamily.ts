import type { RenderRequestContext } from "@server/lib/aiTranslation/types";

// What a model supports, for the request fields that depend on it. The
// model catalog's capability flags come first (`ctx.modelCapabilities`,
// filled in by the gateway); the model-id checks below are the fallback for
// models the catalog doesn't know, and for features the catalog has no flag
// for.

/**
 * Whether the model takes a reasoning setting: the catalog's `reasoning`
 * flag when it has one, else `guess(model)`.
 */
export function supportsReasoning(
    ctx: Pick<RenderRequestContext, "modelCapabilities" | "upstreamModel">,
    guess: (model: string) => boolean
): boolean {
    const flag = ctx.modelCapabilities?.reasoning;
    return flag ?? guess(ctx.upstreamModel);
}

/** OpenAI reasoning models: o-series, gpt-5, gpt-oss. */
export function looksLikeOpenAiReasoningModel(model: string): boolean {
    return /(^|[/.:])(o\d|gpt-5|gpt-oss)/i.test(model);
}

export type ClaudeVersion = {
    // opus, sonnet, haiku, fable, mythos, ... (null for ids without one)
    family: string | null;
    major: number;
    minor: number;
};

/**
 * Claude family and version from any of the id forms providers use:
 * `claude-opus-4-5-20251101`, `claude-3-5-sonnet-latest`,
 * `us.anthropic.claude-sonnet-4-5-20250929-v1:0`, `claude-haiku-4-5@20251001`,
 * `anthropic/claude-sonnet-4.5`. Null when the id isn't a Claude model.
 */
export function claudeVersion(model: string): ClaudeVersion | null {
    const m =
        /claude-(?:([a-z]+)-)?(\d+)(?:[-.](\d)(?!\d))?(?:-([a-z]+))?/i.exec(
            model
        );
    if (!m) return null;
    return {
        family: (m[1] ?? m[4] ?? null)?.toLowerCase() ?? null,
        major: Number(m[2]),
        minor: m[3] ? Number(m[3]) : 0
    };
}

function atLeast(v: ClaudeVersion | null, major: number, minor: number) {
    return (
        v != null &&
        (v.major > major || (v.major === major && v.minor >= minor))
    );
}

// The rules below follow LiteLLM's model map and Anthropic's docs.

/**
 * Native structured output (`output_config.format`): every Claude model
 * from 4.5 on. Older ones (Opus 4.1 and before) use the tool fallback.
 */
export function claudeSupportsNativeStructuredOutput(model: string): boolean {
    return atLeast(claudeVersion(model), 4, 5);
}

/**
 * The `output_config.effort` setting: Opus 4.5+, Sonnet 4.6+, and every
 * 5.x model. Not Haiku 4.5 or Sonnet 4.5.
 */
export function claudeSupportsEffort(model: string): boolean {
    const v = claudeVersion(model);
    if (!v) return false;
    if (v.major >= 5) return true;
    if (v.major < 4) return false;
    if (v.family === "opus") return v.minor >= 5;
    if (v.family === "sonnet") return v.minor >= 6;
    return false;
}

/** Effort levels above high: `xhigh` on 4.7 and later, `max` past Opus 4.5. */
export function claudeSupportsEffortLevel(
    model: string,
    level: "xhigh" | "max"
): boolean {
    if (!claudeSupportsEffort(model)) return false;
    const v = claudeVersion(model);
    if (level === "xhigh") return atLeast(v, 4, 7);
    return !(v?.major === 4 && v.minor === 5);
}

/** Adaptive thinking (`thinking: {type: "adaptive"}`): Claude 4.6 and later. */
export function claudeSupportsAdaptiveThinking(model: string): boolean {
    return atLeast(claudeVersion(model), 4, 6);
}

/**
 * Claude 4.7 and later reject `thinking: {type: "enabled", budget_tokens}`
 * with a 400; adaptive thinking is the only mode.
 */
export function claudeRejectsBudgetThinking(model: string): boolean {
    return atLeast(claudeVersion(model), 4, 7);
}

/** Bedrock accepts a cache_control `ttl` (5m / 1h) on Claude 4.5 and later. */
export function claudeSupportsBedrockCacheTtl(model: string): boolean {
    return atLeast(claudeVersion(model), 4, 5);
}

/**
 * The reasoning effort to send an OpenAI model. OpenAI's scale stops at high
 * here, and `minimal` exists only on the original GPT-5 models (gpt-5,
 * gpt-5-mini, gpt-5-nano); the o-series and GPT-5.1+ reject it, so it
 * becomes `low` there.
 */
export function openAiReasoningEffort(
    model: string,
    effort: "minimal" | "low" | "medium" | "high"
): "minimal" | "low" | "medium" | "high" {
    if (effort !== "minimal") return effort;
    return /(^|\/)gpt-5(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/i.test(model)
        ? "minimal"
        : "low";
}

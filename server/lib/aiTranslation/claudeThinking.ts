import type {
    IrReasoning,
    IrReasoningEffort
} from "@server/lib/aiTranslation/ir";
import {
    claudeRejectsBudgetThinking,
    claudeSupportsAdaptiveThinking,
    claudeSupportsEffort,
    claudeSupportsEffortLevel
} from "@server/lib/aiTranslation/modelFamily";
import { budgetToEffort, effortToBudget } from "@server/lib/aiTranslation/util";

// How a reasoning request is expressed for a Claude model, on any platform
// (Anthropic API, Bedrock Invoke, Vertex, Bedrock Converse). Follows
// LiteLLM's rules:
// - Claude 4.6+ think adaptively, sized by an `output_config.effort` level.
//   4.6 still accepts a thinking budget (deprecated); 4.7+ reject one, so a
//   budget is turned into the nearest effort level there.
// - Older models take `thinking: {type: "enabled", budget_tokens}`, with the
//   budget below max_tokens.
// - The effort beta flag goes along whenever an effort level is sent.

export const CLAUDE_EFFORT_BETA = "effort-2025-11-24";

export type ClaudeThinkingPlan = {
    thinking?: Record<string, unknown>;
    // `output_config.effort`
    effort?: string;
    // max_tokens to send; undefined leaves it to the caller's default.
    maxTokens?: number;
    betas: string[];
};

/** The highest effort level the model takes, at or below `effort`. */
function supportedEffort(model: string, effort: IrReasoningEffort): string {
    if (effort === "minimal") return "low";
    if (effort === "max") {
        if (claudeSupportsEffortLevel(model, "max")) return "max";
        effort = "xhigh";
    }
    if (effort === "xhigh") {
        return claudeSupportsEffortLevel(model, "xhigh") ? "xhigh" : "high";
    }
    return effort;
}

export function planClaudeThinking(args: {
    model: string;
    reasoning: IrReasoning;
    // max_tokens the client asked for, if any.
    maxTokens: number | undefined;
    defaultMaxTokens: number;
}): ClaudeThinkingPlan {
    const { model, reasoning } = args;
    const adaptive =
        claudeSupportsAdaptiveThinking(model) &&
        (reasoning.budgetTokens === undefined ||
            claudeRejectsBudgetThinking(model));

    if (adaptive) {
        const level =
            reasoning.effort ??
            (reasoning.budgetTokens !== undefined
                ? budgetToEffort(reasoning.budgetTokens)
                : undefined);
        const effort =
            level && claudeSupportsEffort(model)
                ? supportedEffort(model, level)
                : undefined;
        return {
            thinking: { type: "adaptive" },
            effort,
            maxTokens: args.maxTokens,
            betas: effort ? [CLAUDE_EFFORT_BETA] : []
        };
    }

    let maxTokens = args.maxTokens ?? args.defaultMaxTokens;
    let budget = Math.max(
        1024,
        reasoning.budgetTokens ??
            effortToBudget(
                reasoning.effort === "minimal" ? "low" : reasoning.effort
            )
    );
    if (maxTokens <= budget) {
        if (args.maxTokens == null) {
            maxTokens = budget + args.defaultMaxTokens;
        } else {
            budget = maxTokens - 1024;
        }
    }
    if (budget < 1024) return { maxTokens: args.maxTokens, betas: [] };
    return {
        thinking: { type: "enabled", budget_tokens: budget },
        maxTokens,
        betas: []
    };
}

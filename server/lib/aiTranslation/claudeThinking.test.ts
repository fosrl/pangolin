import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { planClaudeThinking } from "@server/lib/aiTranslation/claudeThinking";

const plan = (model: string, reasoning: object, maxTokens?: number) =>
    planClaudeThinking({
        model,
        reasoning: { enabled: true, ...reasoning },
        maxTokens,
        defaultMaxTokens: 4096
    });

describe("planClaudeThinking", () => {
    test("older models get a budget below max_tokens", () => {
        const p = plan("claude-sonnet-4-5", { effort: "low" }, 3000);
        assert.deepEqual(p.thinking, { type: "enabled", budget_tokens: 2048 });
        assert.equal(p.effort, undefined);
        // No room for the 1024 minimum: no thinking.
        assert.equal(
            plan("claude-sonnet-4-5", { effort: "low" }, 1500).thinking,
            undefined
        );
    });

    test("4.6+ think adaptively with an effort level and its beta", () => {
        const p = plan("claude-opus-4-6", { effort: "minimal" });
        assert.deepEqual(p.thinking, { type: "adaptive" });
        assert.equal(p.effort, "low");
        assert.deepEqual(p.betas, ["effort-2025-11-24"]);
    });

    test("4.6 keeps a client's budget; 4.7+ turn it into effort", () => {
        assert.equal(
            plan("claude-opus-4-6", { budgetTokens: 2000 }).thinking?.type,
            "enabled"
        );
        const p = plan("claude-opus-4-7", { budgetTokens: 30000 });
        assert.deepEqual(p.thinking, { type: "adaptive" });
        assert.equal(p.effort, "xhigh");
    });

    test("levels a model lacks step down", () => {
        assert.equal(
            plan("claude-opus-4-6", { effort: "xhigh" }).effort,
            "high"
        );
        assert.equal(plan("claude-opus-4-8", { effort: "max" }).effort, "max");
    });
});

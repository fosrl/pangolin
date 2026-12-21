import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    claudeRejectsBudgetThinking,
    claudeSupportsAdaptiveThinking,
    claudeSupportsEffort,
    claudeSupportsEffortLevel,
    claudeSupportsNativeStructuredOutput,
    claudeVersion,
    openAiReasoningEffort,
    supportsReasoning
} from "@server/lib/aiTranslation/modelFamily";

describe("claudeVersion", () => {
    test("reads every provider's id form", () => {
        const cases: Array<
            [
                string,
                { family: string | null; major: number; minor: number } | null
            ]
        > = [
            [
                "claude-opus-4-5-20251101",
                { family: "opus", major: 4, minor: 5 }
            ],
            ["claude-opus-4-20250514", { family: "opus", major: 4, minor: 0 }],
            [
                "claude-3-5-sonnet-latest",
                { family: "sonnet", major: 3, minor: 5 }
            ],
            [
                "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
                { family: "sonnet", major: 4, minor: 5 }
            ],
            [
                "claude-haiku-4-5@20251001",
                { family: "haiku", major: 4, minor: 5 }
            ],
            [
                "anthropic/claude-sonnet-4.5",
                { family: "sonnet", major: 4, minor: 5 }
            ],
            ["claude-fable-5", { family: "fable", major: 5, minor: 0 }],
            ["gpt-4o", null]
        ];
        for (const [model, expected] of cases) {
            assert.deepEqual(claudeVersion(model), expected, model);
        }
    });
});

describe("Claude feature rules", () => {
    test("native structured output from 4.5 on", () => {
        assert.equal(
            claudeSupportsNativeStructuredOutput("claude-opus-4-1"),
            false
        );
        assert.equal(
            claudeSupportsNativeStructuredOutput("claude-haiku-4-5@20251001"),
            true
        );
        assert.equal(
            claudeSupportsNativeStructuredOutput("claude-3-5-haiku"),
            false
        );
    });

    test("effort: Opus 4.5+, Sonnet 4.6+, every 5.x", () => {
        assert.equal(claudeSupportsEffort("claude-opus-4-5"), true);
        assert.equal(claudeSupportsEffort("claude-sonnet-4-5"), false);
        assert.equal(claudeSupportsEffort("claude-haiku-4-5"), false);
        assert.equal(claudeSupportsEffort("claude-sonnet-4-6"), true);
        assert.equal(claudeSupportsEffort("claude-haiku-5-5"), true);
        assert.equal(
            claudeSupportsEffortLevel("claude-opus-4-6", "xhigh"),
            false
        );
        assert.equal(
            claudeSupportsEffortLevel("claude-opus-4-7", "xhigh"),
            true
        );
        assert.equal(
            claudeSupportsEffortLevel("claude-opus-4-5", "max"),
            false
        );
        assert.equal(claudeSupportsEffortLevel("claude-opus-4-6", "max"), true);
    });

    test("adaptive thinking from 4.6; budgets rejected from 4.7", () => {
        assert.equal(claudeSupportsAdaptiveThinking("claude-opus-4-6"), true);
        assert.equal(claudeSupportsAdaptiveThinking("claude-opus-4-5"), false);
        assert.equal(claudeRejectsBudgetThinking("claude-opus-4-6"), false);
        assert.equal(claudeRejectsBudgetThinking("claude-opus-4-7"), true);
    });
});

describe("supportsReasoning", () => {
    const guess = () => true;
    test("the catalog's flag wins over the guess", () => {
        assert.equal(
            supportsReasoning(
                { upstreamModel: "m", modelCapabilities: { reasoning: false } },
                guess
            ),
            false
        );
    });
    test("unknown falls back to the guess", () => {
        assert.equal(
            supportsReasoning(
                { upstreamModel: "m", modelCapabilities: { reasoning: null } },
                guess
            ),
            true
        );
        assert.equal(supportsReasoning({ upstreamModel: "m" }, guess), true);
    });
});

describe("openAiReasoningEffort", () => {
    test("minimal only on the original GPT-5 models", () => {
        for (const model of ["gpt-5", "gpt-5-mini", "gpt-5-nano-2025-08-07"]) {
            assert.equal(openAiReasoningEffort(model, "minimal"), "minimal");
        }
        for (const model of ["gpt-5.1", "gpt-6-luna", "o4-mini"]) {
            assert.equal(openAiReasoningEffort(model, "minimal"), "low", model);
        }
        assert.equal(openAiReasoningEffort("gpt-6-luna", "high"), "high");
    });
});

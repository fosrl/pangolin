import { z } from "zod";
import { AI_GUARDRAIL_ACTIONS } from "@app/lib/aiAppCatalog";
import { TierFeature } from "@server/lib/billing/tierMatrix";
import {
    aiPiiDetectorsSchema,
    aiRegexRulesSchema
} from "@server/lib/aiGovernance/guardrails";

/**
 * Guardrail body fields shared by createAiGuardrail and updateAiGuardrail,
 * with their descriptions, and the paid-feature marks both routes put on them
 * (see paidField). Create adds defaults, so each route does its own wrapping.
 */
export const guardrailFields = {
    secretsEnabled: z
        .boolean()
        .describe("Detect secrets such as API keys, tokens and private keys."),
    secretsAction: z
        .enum(AI_GUARDRAIL_ACTIONS)
        .describe(
            "What to do when a secret is found: block the request, redact the secret, or only log it (detect)."
        ),
    piiDetectors: aiPiiDetectorsSchema.describe(
        "Built-in personal data detectors to turn on, each with its action. Replaces the current list."
    ),
    regexRules: aiRegexRulesSchema.describe(
        "Custom rules, as RE2 patterns (no lookaround or backreferences). Replaces the current list."
    ),
    enabled: z.boolean()
};

const aiGovernance = {
    feature: TierFeature.AiGovernance,
    label: "AI governance"
} as const;

const secretsDetection = {
    feature: TierFeature.AiSecretsDetection,
    label: "AI secrets detection"
} as const;

export const guardrailPaid = {
    secretsEnabled: { ...secretsDetection, off: [false] },
    secretsAction: { ...secretsDetection, off: ["block"] },
    piiDetectors: { ...aiGovernance, off: [[]] },
    regexRules: { ...aiGovernance, off: [[]] },
    enabled: { ...aiGovernance, off: [false] }
};

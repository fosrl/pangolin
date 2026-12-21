// AI guardrails (secrets detection, built-in PII detectors, custom regex
// rules): validation and parsing of the JSON stored in aiGuardrails. No
// database access here, so policy code and tests can use it.

import { z } from "zod";
import {
    AI_GUARDRAIL_ACTIONS,
    AI_PII_DEFINITIONS,
    AI_PII_TYPES,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiRegexPatternError,
    type AiGuardrailAction,
    type AiPiiDetector,
    type AiRegexFlags,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import type { AiGuardrail } from "@server/db";
import { compileGuardrailRegex } from "./guardrailRegex";

export const MAX_AI_REGEX_RULES = 100;

/** Why a pattern can't run in olm or the AI gateway, or null. */
function guardrailPatternError(
    pattern: string,
    flags: AiRegexFlags
): string | null {
    const error = aiRegexPatternError(pattern);
    if (error) return error;
    const compiled = compileGuardrailRegex(pattern, flags);
    return "error" in compiled ? compiled.error : null;
}

export const aiRegexRuleSchema = z
    .strictObject({
        name: z.string().trim().min(1).max(255),
        pattern: z.string().min(1).max(1000),
        flags: z.enum(AI_REGEX_FLAGS).default(""),
        action: z.enum(AI_GUARDRAIL_ACTIONS).default("block"),
        redactionStrategy: z.enum(AI_REDACTION_STRATEGIES).default("replace"),
        entityType: z
            .string()
            .trim()
            .max(64)
            .regex(/^[A-Za-z0-9_]*$/)
            .default(""),
        allowedValues: z.array(z.string().max(1000)).max(500).default([])
    })
    .superRefine((rule, ctx) => {
        const error = guardrailPatternError(rule.pattern, rule.flags);
        if (error) {
            ctx.addIssue({ code: "custom", path: ["pattern"], message: error });
        }
    });

const aiPiiDetectorSchema = z
    .strictObject({
        type: z.enum(AI_PII_TYPES),
        action: z.enum(AI_GUARDRAIL_ACTIONS),
        pattern: z.string().min(1).max(1000).optional(),
        allowedValues: z.array(z.string().max(1000)).max(500).optional()
    })
    .superRefine((detector, ctx) => {
        const error =
            detector.pattern !== undefined &&
            guardrailPatternError(
                detector.pattern,
                AI_PII_DEFINITIONS[detector.type].flags
            );
        if (error) {
            ctx.addIssue({ code: "custom", path: ["pattern"], message: error });
        }
    });

/** One detector per type; a later entry replaces an earlier one. */
function uniquePii(detectors: AiPiiDetector[]): AiPiiDetector[] {
    return [...new Map(detectors.map((d) => [d.type, d])).values()];
}

/** The built-in PII detectors a guardrail turns on. */
export const aiPiiDetectorsSchema = z
    .array(aiPiiDetectorSchema)
    .max(AI_PII_TYPES.length)
    .transform(uniquePii);

export const aiRegexRulesSchema = z
    .array(aiRegexRuleSchema)
    .max(MAX_AI_REGEX_RULES);

/** Regex rules stored as JSON, dropping any that no longer validate. */
export function parseRegexRules(
    value: string | null | undefined
): AiRegexRule[] {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed)) return [];
        const rules: AiRegexRule[] = [];
        for (const entry of parsed) {
            const result = aiRegexRuleSchema.safeParse(entry);
            if (result.success) rules.push(result.data as AiRegexRule);
        }
        return rules;
    } catch {
        return [];
    }
}

/** PII detectors stored as JSON, dropping any that no longer validate. */
export function parsePiiDetectors(
    value: string | null | undefined
): AiPiiDetector[] {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed)) return [];
        return uniquePii(
            parsed.flatMap((entry) => {
                const result = aiPiiDetectorSchema.safeParse(entry);
                return result.success ? [result.data] : [];
            })
        );
    } catch {
        return [];
    }
}

/** The scope columns a guardrail (like a budget) can be set on. */
export type AiGuardrailScopeFields = {
    providerId: number | null;
    modelId: number | null;
    resourceId: number | null;
    siteResourceId: number | null;
    roleId: number | null;
    virtualApiKeyId: string | null;
};

/** A guardrail as the API returns it, with its JSON columns parsed. */
export type AiGuardrailView = AiGuardrailScopeFields & {
    guardrailId: number;
    orgId: string;
    secretsEnabled: boolean;
    secretsAction: AiGuardrailAction;
    piiDetectors: AiPiiDetector[];
    regexRules: AiRegexRule[];
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
};

export function toAiGuardrailView(row: AiGuardrail): AiGuardrailView {
    return {
        guardrailId: row.guardrailId,
        orgId: row.orgId,
        providerId: row.providerId,
        modelId: row.modelId,
        resourceId: row.resourceId,
        siteResourceId: row.siteResourceId,
        roleId: row.roleId,
        virtualApiKeyId: row.virtualApiKeyId,
        secretsEnabled: row.secretsEnabled,
        secretsAction: row.secretsAction,
        piiDetectors: parsePiiDetectors(row.piiDetectors),
        regexRules: parseRegexRules(row.regexRules),
        enabled: row.enabled,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt
    };
}

/** Whether a guardrail turns anything on. */
export function guardrailIsEmpty(values: {
    secretsEnabled: boolean;
    piiDetectors: unknown[];
    regexRules: unknown[];
}): boolean {
    return (
        !values.secretsEnabled &&
        values.piiDetectors.length === 0 &&
        values.regexRules.length === 0
    );
}

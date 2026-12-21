import { z } from "zod";
import { db, roleAiAppLists, aiAppLists, Transaction } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import {
    AI_GUARDRAIL_ACTIONS,
    AI_PII_TYPES,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiRegexPatternError,
    isAiAppId,
    type AiPiiDetector,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";

export const MAX_AI_REGEX_RULES = 100;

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
        const error = aiRegexPatternError(rule.pattern);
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
            aiRegexPatternError(detector.pattern);
        if (error) {
            ctx.addIssue({ code: "custom", path: ["pattern"], message: error });
        }
    });

/** One detector per type; a later entry replaces an earlier one. */
function uniquePii(detectors: AiPiiDetector[]): AiPiiDetector[] {
    return [...new Map(detectors.map((d) => [d.type, d])).values()];
}

/** The built-in PII detectors a list turns on. */
export const aiPiiDetectorsSchema = z
    .array(aiPiiDetectorSchema)
    .max(AI_PII_TYPES.length)
    .transform(uniquePii);

export const aiAppIdsSchema = z
    .array(z.string().refine(isAiAppId, { message: "Unknown AI app" }))
    .max(100)
    .transform((ids) => [...new Set(ids)]);

/** App ids stored on a list, ignoring any no longer in the catalog. */
export function parseListApps(value: string | null | undefined): string[] {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed)
            ? parsed.filter(
                  (id): id is string => typeof id === "string" && isAiAppId(id)
              )
            : [];
    } catch {
        return [];
    }
}

/** Regex rules stored on a list, dropping any that no longer validate. */
export function parseListRules(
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

/** PII detectors stored on a list, dropping any that no longer validate. */
export function parseListPii(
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

/** Ids of the AI Governances each of these roles selects. */
export async function getListIdsForRoles(
    roleIds: number[],
    trx: Transaction | typeof db = db
): Promise<number[]> {
    if (roleIds.length === 0) return [];
    const rows = await trx
        .selectDistinct({ aiAppListId: roleAiAppLists.aiAppListId })
        .from(roleAiAppLists)
        .where(inArray(roleAiAppLists.roleId, roleIds));
    return rows.map((r) => r.aiAppListId);
}

/** Roles that select this list. */
export async function getRoleIdsUsingAiAppList(
    aiAppListId: number,
    trx: Transaction | typeof db = db
): Promise<number[]> {
    const rows = await trx
        .select({ roleId: roleAiAppLists.roleId })
        .from(roleAiAppLists)
        .where(eq(roleAiAppLists.aiAppListId, aiAppListId));
    return rows.map((r) => r.roleId);
}

export async function allAiAppListsBelongToOrg(
    orgId: string,
    listIds: number[],
    trx: Transaction | typeof db = db
): Promise<boolean> {
    if (listIds.length === 0) return true;
    const rows = await trx
        .select({ id: aiAppLists.aiAppListId })
        .from(aiAppLists)
        .where(
            and(
                eq(aiAppLists.orgId, orgId),
                inArray(aiAppLists.aiAppListId, listIds)
            )
        );
    return rows.length === new Set(listIds).size;
}

/** Replaces the lists a role selects. */
export async function setRoleAiAppListIds(
    trx: Transaction | typeof db,
    roleId: number,
    listIds: number[]
): Promise<void> {
    await trx.delete(roleAiAppLists).where(eq(roleAiAppLists.roleId, roleId));
    const unique = [...new Set(listIds)];
    if (unique.length > 0) {
        await trx
            .insert(roleAiAppLists)
            .values(unique.map((aiAppListId) => ({ roleId, aiAppListId })));
    }
}

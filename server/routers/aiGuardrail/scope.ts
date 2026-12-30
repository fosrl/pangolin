import { z } from "zod";
import { and, eq, isNull, ne, type SQL } from "drizzle-orm";
import {
    aiGuardrails,
    aiModels,
    aiProviders,
    db,
    resources,
    roles,
    siteResources,
    virtualApiKeys
} from "@server/db";
import type { AiGuardrailScopeFields } from "@server/lib/aiGovernance/guardrails";

export const GUARDRAIL_SCOPE_ERROR =
    "Only one of providerId, modelId, resourceId, siteResourceId, roleId, or virtualApiKeyId may be set on a guardrail";

/** How many scope columns are set. A guardrail may set at most one. */
export function guardrailScopeFieldCount(
    data: Partial<AiGuardrailScopeFields>
): number {
    return [
        data.providerId,
        data.modelId,
        data.resourceId,
        data.siteResourceId,
        data.roleId,
        data.virtualApiKeyId
    ].filter((value) => value !== null && value !== undefined).length;
}

/** Rejects a guardrail with more than one scope column set. */
export function refineGuardrailScopeFields(
    data: Partial<AiGuardrailScopeFields>,
    ctx: z.RefinementCtx
) {
    if (guardrailScopeFieldCount(data) > 1) {
        ctx.addIssue({
            code: "custom",
            message: GUARDRAIL_SCOPE_ERROR,
            path: ["providerId"]
        });
    }
}

/**
 * Why a scope can't be used in this org, or null. Each set scope id must
 * belong to the org (a model through its provider).
 */
export async function checkGuardrailScopeOwnership(
    orgId: string,
    scope: Partial<AiGuardrailScopeFields>
): Promise<string | null> {
    if (scope.providerId != null) {
        const [row] = await db
            .select({ orgId: aiProviders.orgId })
            .from(aiProviders)
            .where(eq(aiProviders.providerId, scope.providerId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `AI provider with ID ${scope.providerId} not found in this organization`;
        }
    }
    if (scope.modelId != null) {
        const [row] = await db
            .select({ orgId: aiProviders.orgId })
            .from(aiModels)
            .innerJoin(
                aiProviders,
                eq(aiModels.providerId, aiProviders.providerId)
            )
            .where(eq(aiModels.modelId, scope.modelId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `AI model with ID ${scope.modelId} not found in this organization`;
        }
    }
    if (scope.resourceId != null) {
        const [row] = await db
            .select({ orgId: resources.orgId })
            .from(resources)
            .where(eq(resources.resourceId, scope.resourceId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `Resource with ID ${scope.resourceId} not found in this organization`;
        }
    }
    if (scope.siteResourceId != null) {
        const [row] = await db
            .select({ orgId: siteResources.orgId })
            .from(siteResources)
            .where(eq(siteResources.siteResourceId, scope.siteResourceId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `Site resource with ID ${scope.siteResourceId} not found in this organization`;
        }
    }
    if (scope.roleId != null) {
        const [row] = await db
            .select({ orgId: roles.orgId })
            .from(roles)
            .where(eq(roles.roleId, scope.roleId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `Role with ID ${scope.roleId} not found in this organization`;
        }
    }
    if (scope.virtualApiKeyId != null) {
        const [row] = await db
            .select({ orgId: virtualApiKeys.orgId })
            .from(virtualApiKeys)
            .where(eq(virtualApiKeys.virtualApiKeyId, scope.virtualApiKeyId))
            .limit(1);
        if (row?.orgId !== orgId) {
            return `Virtual API key with ID ${scope.virtualApiKeyId} not found in this organization`;
        }
    }
    return null;
}

/**
 * Whether another guardrail already uses this scope. There is one guardrail
 * per scope; the unique constraints can't cover the org-wide one (all scope
 * columns null), so this checks it in code.
 */
export async function guardrailScopeTaken(
    orgId: string,
    scope: AiGuardrailScopeFields,
    exceptGuardrailId?: number
): Promise<boolean> {
    const scopeCondition: SQL | undefined =
        scope.providerId !== null
            ? eq(aiGuardrails.providerId, scope.providerId)
            : scope.modelId !== null
              ? eq(aiGuardrails.modelId, scope.modelId)
              : scope.resourceId !== null
                ? eq(aiGuardrails.resourceId, scope.resourceId)
                : scope.siteResourceId !== null
                  ? eq(aiGuardrails.siteResourceId, scope.siteResourceId)
                  : scope.roleId !== null
                    ? eq(aiGuardrails.roleId, scope.roleId)
                    : scope.virtualApiKeyId !== null
                      ? eq(aiGuardrails.virtualApiKeyId, scope.virtualApiKeyId)
                      : and(
                            eq(aiGuardrails.orgId, orgId),
                            isNull(aiGuardrails.providerId),
                            isNull(aiGuardrails.modelId),
                            isNull(aiGuardrails.resourceId),
                            isNull(aiGuardrails.siteResourceId),
                            isNull(aiGuardrails.roleId),
                            isNull(aiGuardrails.virtualApiKeyId)
                        );

    const [existing] = await db
        .select({ guardrailId: aiGuardrails.guardrailId })
        .from(aiGuardrails)
        .where(
            exceptGuardrailId !== undefined
                ? and(
                      scopeCondition,
                      ne(aiGuardrails.guardrailId, exceptGuardrailId)
                  )
                : scopeCondition
        )
        .limit(1);
    return !!existing;
}

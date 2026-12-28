/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { aiGuardrails, aiModels, clientOrgRoles, db } from "@server/db";
import type { GatewayGuardrailContext } from "@server/lib/aiGovernance/gatewayGuardrails";
import type { PolicyGuardrail } from "@server/lib/aiGovernance/policy";
import { modelKeyMatches } from "@server/lib/aiModelKeyMatch";

async function machineClientRoleIds(
    clientId: number,
    orgId: string
): Promise<number[]> {
    const rows = await db
        .select({ roleId: clientOrgRoles.roleId })
        .from(clientOrgRoles)
        .where(
            and(
                eq(clientOrgRoles.clientId, clientId),
                eq(clientOrgRoles.orgId, orgId)
            )
        );
    return rows.map((r) => r.roleId);
}

/**
 * The enabled guardrails of every scope a request falls under: the org, the
 * provider, the models whose key matches, the resource, the sender's roles
 * and the virtual API key.
 */
export async function fetchApplicableGuardrails(
    ctx: GatewayGuardrailContext
): Promise<PolicyGuardrail[]> {
    const [models, clientRoleIds] = await Promise.all([
        db
            .select({ modelId: aiModels.modelId, modelKey: aiModels.modelKey })
            .from(aiModels)
            .where(
                and(
                    eq(aiModels.providerId, ctx.providerId),
                    eq(aiModels.enabled, true)
                )
            ),
        ctx.machineClientId != null
            ? machineClientRoleIds(ctx.machineClientId, ctx.orgId)
            : []
    ]);
    const modelIds = models
        .filter((m) => modelKeyMatches(m.modelKey, ctx.requestedModel))
        .map((m) => m.modelId);
    const roleIds = [...ctx.roleIds, ...clientRoleIds];

    const scopes: (SQL | undefined)[] = [
        // Org-wide
        and(
            isNull(aiGuardrails.providerId),
            isNull(aiGuardrails.modelId),
            isNull(aiGuardrails.resourceId),
            isNull(aiGuardrails.siteResourceId),
            isNull(aiGuardrails.roleId),
            isNull(aiGuardrails.virtualApiKeyId)
        ),
        eq(aiGuardrails.providerId, ctx.providerId)
    ];
    if (modelIds.length > 0) {
        scopes.push(inArray(aiGuardrails.modelId, modelIds));
    }
    if (ctx.resourceId != null) {
        scopes.push(eq(aiGuardrails.resourceId, ctx.resourceId));
    }
    if (ctx.siteResourceId != null) {
        scopes.push(eq(aiGuardrails.siteResourceId, ctx.siteResourceId));
    }
    if (roleIds.length > 0) {
        scopes.push(inArray(aiGuardrails.roleId, roleIds));
    }
    if (ctx.virtualApiKeyId != null) {
        scopes.push(eq(aiGuardrails.virtualApiKeyId, ctx.virtualApiKeyId));
    }

    return db
        .select({
            secretsEnabled: aiGuardrails.secretsEnabled,
            secretsAction: aiGuardrails.secretsAction,
            piiDetectors: aiGuardrails.piiDetectors,
            regexRules: aiGuardrails.regexRules
        })
        .from(aiGuardrails)
        .where(
            and(
                eq(aiGuardrails.orgId, ctx.orgId),
                eq(aiGuardrails.enabled, true),
                or(...scopes)
            )
        )
        .orderBy(aiGuardrails.guardrailId);
}

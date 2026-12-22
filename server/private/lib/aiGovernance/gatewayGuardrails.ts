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

import { LRUCache } from "lru-cache";
import type { AiCapability } from "@server/lib/aiCapabilities";
import type {
    GatewayGuardrailContext,
    GatewayGuardrailResult
} from "@server/lib/aiGovernance/gatewayGuardrails";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";
import { localCache } from "@server/lib/cache";
import logger from "@server/logger";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { fetchApplicableGuardrails } from "./applicableGuardrails";
import { compileGuardrails, type CompiledGuardrails } from "./inspect";
import { inspectRequestBody } from "./inspectRequest";
import { getAiGovernanceLogRetentionDays, logAiGovernanceEvents } from "./logs";
import { mergeGuardrails } from "./regulate";

export type { GatewayGuardrailContext, GatewayGuardrailResult };

// How long a guardrail change can take to reach the gateway. The same as for
// budgets.
const RESOLVE_CACHE_SECONDS = 8;

// Compiled guardrails by their content, so they outlive the cache above and
// requests that resolve to the same guardrails share them.
const compiledGuardrails = new LRUCache<string, CompiledGuardrails>({
    max: 200
});

/**
 * The merged guardrails that apply to a request, or null when there are none
 * or the org isn't licensed for them.
 */
async function resolveGuardrails(
    ctx: GatewayGuardrailContext
): Promise<CompiledGuardrails | null> {
    const cacheKey = `aiGateway:guardrails:${JSON.stringify([
        ctx.orgId,
        ctx.providerId,
        ctx.requestedModel,
        ctx.resourceId,
        ctx.siteResourceId,
        [...ctx.roleIds].sort((a, b) => a - b),
        ctx.machineClientId,
        ctx.virtualApiKeyId
    ])}`;
    const cached = localCache.get<{ guardrails: CompiledGuardrails | null }>(
        cacheKey
    );
    if (cached) return cached.guardrails;

    const guardrails = await loadGuardrails(ctx);
    localCache.set(cacheKey, { guardrails }, RESOLVE_CACHE_SECONDS);
    return guardrails;
}

async function loadGuardrails(
    ctx: GatewayGuardrailContext
): Promise<CompiledGuardrails | null> {
    const rows = await fetchApplicableGuardrails(ctx);
    if (rows.length === 0) return null;

    const [licensed, secretsDetection] = await Promise.all([
        isLicensedOrSubscribed(ctx.orgId, tierMatrix[TierFeature.AiGovernance]),
        isLicensedOrSubscribed(
            ctx.orgId,
            tierMatrix[TierFeature.AiSecretsDetection]
        )
    ]);
    if (!licensed) return null;

    const merged = mergeGuardrails(rows, { secretsDetection });
    if (!merged.secrets && merged.regex.length === 0) return null;

    const key = JSON.stringify(merged);
    let compiled = compiledGuardrails.get(key);
    if (!compiled) {
        compiled = compileGuardrails(merged);
        compiledGuardrails.set(key, compiled);
        if (compiled.problems.length > 0) {
            logger.warn("AI guardrail rules skipped by the AI gateway", {
                orgId: ctx.orgId,
                problems: compiled.problems
            });
        }
    }
    return compiled;
}

/** Adds what the guardrails did to the AI governance log. */
async function logVerdict(
    ctx: GatewayGuardrailContext,
    action: "blocked" | "redacted" | "detected",
    rules: string[]
): Promise<void> {
    try {
        if ((await getAiGovernanceLogRetentionDays(ctx.orgId)) === 0) return;
        logAiGovernanceEvents([
            {
                orgId: ctx.orgId,
                clientId: ctx.machineClientId,
                userId: ctx.userId,
                appId: null,
                resourceId: ctx.resourceId,
                siteResourceId: ctx.siteResourceId,
                virtualApiKeyId: ctx.virtualApiKeyId,
                action,
                rules: JSON.stringify(rules),
                host: ctx.host,
                count: 1,
                timestamp: Math.floor(Date.now() / 1000)
            }
        ]);
    } catch (error) {
        logger.error("Failed to log AI gateway guardrail event", { error });
    }
}

/**
 * Checks a request body against the guardrails that apply to it. Redactions
 * are made in the body itself. Throws when the guardrails can't be loaded, so
 * the request fails rather than going out unchecked.
 */
export async function applyGatewayGuardrails(
    ctx: GatewayGuardrailContext,
    capability: AiCapability,
    body: unknown
): Promise<GatewayGuardrailResult> {
    const guardrails = await resolveGuardrails(ctx);
    if (!guardrails) return { blockedBy: [] };

    const verdict = await inspectRequestBody(guardrails, capability, body);
    if (verdict.blocked) {
        const blockedBy = [...verdict.blocking];
        void logVerdict(ctx, "blocked", blockedBy);
        return { blockedBy };
    }
    if (verdict.redacted.size > 0) {
        void logVerdict(ctx, "redacted", verdict.rules);
    } else if (verdict.detected.size > 0) {
        void logVerdict(ctx, "detected", verdict.rules);
    }
    return { blockedBy: [] };
}

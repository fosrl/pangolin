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

// Pure policy building for regulated AI apps, kept apart from the database so
// it can be tested on its own. regulation.ts loads the inputs.

import {
    AI_APP_CATALOG,
    AI_PII_DEFINITIONS,
    strictestAction,
    type AiAppUpstreamRoute,
    type AiGuardrailAction,
    type AiPiiDetector,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import {
    parsePiiDetectors,
    parseRegexRules
} from "@server/lib/aiGovernance/guardrails";
import type {
    AiPolicyAppAction,
    AiPolicyGuardrails,
    AiPolicyRegexRule,
    CollectedLists,
    PolicyGuardrail,
    RegulatedApp
} from "@server/lib/aiGovernance/policy";

/** Merges a rule into the set, keeping the stricter action on duplicates. */
function addRule(
    into: Map<string, AiPolicyRegexRule>,
    rule: AiPolicyRegexRule
) {
    const key = `${rule.flags}/${rule.pattern}`;
    const existing = into.get(key);
    if (!existing) {
        into.set(key, rule);
        return;
    }
    into.set(key, {
        ...existing,
        action: strictestAction(existing.action, rule.action),
        // An allowed value only exempts a match when every guardrail allows it.
        allowedValues: existing.allowedValues.filter((v) =>
            rule.allowedValues.some((o) => o.toLowerCase() === v.toLowerCase())
        )
    });
}

/** The regex rule olm runs for a built-in PII detector. */
function piiRule(detector: AiPiiDetector): AiPolicyRegexRule {
    const { name, pattern, flags, validate } =
        AI_PII_DEFINITIONS[detector.type];
    return {
        name,
        pattern: detector.pattern ?? pattern,
        flags,
        action: detector.action,
        redactionStrategy: "replace",
        entityType: detector.type,
        allowedValues: detector.allowedValues ?? [],
        ...(validate ? { validate } : {})
    };
}

export type ApprovalDecision = "approved" | "denied" | "pending";

export type RegulateOptions = {
    /** Whether the org may use secrets detection. */
    secretsDetection: boolean;
};

/**
 * The union of several guardrails: secrets on if any turns it on, with the
 * strictest action, and every detector and rule, with the strictest action
 * where two match the same pattern.
 */
export function mergeGuardrails(
    guardrails: PolicyGuardrail[],
    options: RegulateOptions
): AiPolicyGuardrails {
    let secrets: AiGuardrailAction | null = null;
    const pii: AiPolicyRegexRule[] = [];
    const custom: AiRegexRule[] = [];
    for (const guardrail of guardrails) {
        if (options.secretsDetection && guardrail.secretsEnabled) {
            secrets = secrets
                ? strictestAction(secrets, guardrail.secretsAction)
                : guardrail.secretsAction;
        }
        pii.push(...parsePiiDetectors(guardrail.piiDetectors).map(piiRule));
        custom.push(...parseRegexRules(guardrail.regexRules));
    }

    // Built-in detectors first, so a custom rule with the same pattern
    // merges into the detector and keeps its validation.
    const regex = new Map<string, AiPolicyRegexRule>();
    for (const rule of pii) addRule(regex, rule);
    for (const rule of custom) addRule(regex, rule);

    return {
        secrets: secrets ? { action: secrets } : null,
        regex: [...regex.values()]
    };
}

/**
 * What each regulated app gets. Every regulated app gets the same guardrails:
 * the merge of the device's role guardrails (see mergeGuardrails). Blocked
 * apps are left out; a block list beats a regulate list.
 *
 * @param guardrails The guardrails of the device user's roles.
 * @param gateways URL of each gateway site resource the client can reach.
 * @param decisions Latest approval decision per app for the device's user.
 * @param hasUser Whether the device belongs to a user (approvals are per user).
 */
export function buildRegulatedApps(
    collected: CollectedLists,
    guardrails: PolicyGuardrail[],
    gateways: Map<number, string>,
    decisions: Map<string, ApprovalDecision>,
    hasUser: boolean,
    options: RegulateOptions
): Map<string, RegulatedApp> {
    const { blocked, regulated, needsApproval } = collected;
    const result = new Map<string, RegulatedApp>();
    const merged = mergeGuardrails(guardrails, options);

    for (const app of AI_APP_CATALOG) {
        const lists = regulated.get(app.id);
        if (!lists || blocked.has(app.id)) continue;
        // Block-only apps have no model endpoints to inspect.
        if (app.inspectPaths.length === 0) continue;

        let action: AiPolicyAppAction = "regulate";
        if (needsApproval.has(app.id)) {
            if (!hasUser) {
                action = "block";
            } else {
                const decision = decisions.get(app.id);
                action =
                    decision === "approved"
                        ? "regulate"
                        : decision === "denied"
                          ? "denied"
                          : decision === "pending"
                            ? "pending"
                            : "request";
            }
        }
        if (action !== "regulate") {
            result.set(app.id, { action });
            continue;
        }

        let upstream: { url: string; routes: AiAppUpstreamRoute[] } | null =
            null;
        for (const list of lists) {
            // The first list that routes through a gateway this client can
            // reach wins. Otherwise the app is governed on the device.
            if (
                !upstream &&
                list.routing === "gateway" &&
                list.gatewaySiteResourceId != null &&
                app.upstreamRoutes?.length
            ) {
                const url = gateways.get(list.gatewaySiteResourceId);
                if (url) upstream = { url, routes: app.upstreamRoutes };
            }
        }

        result.set(app.id, {
            action,
            inspectPaths: app.inspectPaths,
            guardrails: merged,
            ...(upstream ? { upstream } : {})
        });
    }
    return result;
}

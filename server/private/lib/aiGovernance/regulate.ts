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
    strictestAction,
    type AiAppUpstreamRoute,
    type AiGuardrailAction,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import { parseListRules } from "@server/lib/aiGovernance/lists";
import type {
    AiPolicyAppAction,
    AiPolicyRegexRule,
    CollectedLists,
    RegulatedApp
} from "@server/lib/aiGovernance/policy";

/** Merges a rule into the set, keeping the stricter action on duplicates. */
function addRule(into: Map<string, AiPolicyRegexRule>, rule: AiRegexRule) {
    const key = `${rule.flags}/${rule.pattern}`;
    const { template: _template, ...policyRule } = rule;
    const existing = into.get(key);
    if (!existing) {
        into.set(key, policyRule);
        return;
    }
    into.set(key, {
        ...existing,
        action: strictestAction(existing.action, rule.action),
        // An allowed value only exempts a match when every list allows it.
        allowedValues: existing.allowedValues.filter((v) =>
            rule.allowedValues.some((o) => o.toLowerCase() === v.toLowerCase())
        )
    });
}

export type ApprovalDecision = "approved" | "denied" | "pending";

export type RegulateOptions = {
    /** Whether the org may use secrets detection. */
    secretsDetection: boolean;
};

/**
 * What each regulated app gets. An app regulated by several lists gets the
 * union of their guardrails (secrets on if any list turns it on, the
 * strictest action of each rule). Blocked apps are left out; a block list
 * beats a regulate list.
 *
 * @param gateways URL of each gateway site resource the client can reach.
 * @param decisions Latest approval decision per app for the device's user.
 * @param hasUser Whether the device belongs to a user (approvals are per user).
 */
export function buildRegulatedApps(
    collected: CollectedLists,
    gateways: Map<number, string>,
    decisions: Map<string, ApprovalDecision>,
    hasUser: boolean,
    options: RegulateOptions
): Map<string, RegulatedApp> {
    const { blocked, regulated, needsApproval } = collected;
    const result = new Map<string, RegulatedApp>();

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

        let secrets: AiGuardrailAction | null = null;
        const regex = new Map<string, AiPolicyRegexRule>();
        let upstream: { url: string; routes: AiAppUpstreamRoute[] } | null =
            null;
        for (const list of lists) {
            if (options.secretsDetection && list.secretsEnabled) {
                secrets = secrets
                    ? strictestAction(secrets, list.secretsAction)
                    : list.secretsAction;
            }
            for (const rule of parseListRules(list.regexRules)) {
                addRule(regex, rule);
            }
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
            guardrails: {
                secrets: secrets ? { action: secrets } : null,
                regex: [...regex.values()]
            },
            ...(upstream ? { upstream } : {})
        });
    }
    return result;
}

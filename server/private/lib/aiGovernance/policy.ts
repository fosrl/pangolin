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

// Pure policy building for AI app governance, kept apart from the database so
// it can be tested on its own. resolve.ts loads the inputs.

import {
    AI_APP_CATALOG,
    strictestAction,
    type AiAppDefinition,
    type AiAppMatcher,
    type AiAppUpstreamRoute,
    type AiGuardrailAction,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import { parseListApps, parseListRules } from "./lists";

/**
 * What olm does with an app's requests:
 * - allow: pass through untouched. Only sent for apps that share a host with
 *   a governed app, so olm can tell their requests apart.
 * - block: blocked by a block list, or approval needed on a machine client.
 * - regulate: guardrails apply, and the request may go to the gateway.
 * - request: needs approval and the user has not asked yet. olm sends
 *   olm/ai/approval/request on first use and blocks the request as pending.
 * - pending: approval asked for, not decided yet. Blocked.
 * - denied: an admin denied the approval. Blocked.
 */
export type AiPolicyAppAction =
    "allow" | "block" | "regulate" | "request" | "pending" | "denied";

export type AiPolicyRegexRule = Omit<AiRegexRule, "template">;

export type AiPolicyGuardrails = {
    /** Secrets detection, when any list regulating the app turns it on. */
    secrets: { action: AiGuardrailAction } | null;
    regex: AiPolicyRegexRule[];
};

export type AiPolicyApp = {
    id: string;
    name: string;
    matchers: AiAppMatcher[];
    action: AiPolicyAppAction;
    guardrails?: AiPolicyGuardrails;
    /** Path patterns of the requests the guardrails run on. */
    inspectPaths?: string[];
    /** Send these provider API requests to the gateway instead. */
    upstream?: { url: string; routes: AiAppUpstreamRoute[] };
};

/** The fields of an AI app list the policy depends on. */
export type PolicyList = {
    aiAppListId: number;
    mode: string;
    apps: string;
    secretsEnabled: boolean;
    secretsAction: AiGuardrailAction;
    regexRules: string;
    routing: string;
    gatewaySiteResourceId: number | null;
};

/** One list selected by one role with AI governance enabled. */
export type RoleListRow = {
    roleId: number;
    requireApproval: boolean;
    list: PolicyList;
};

export type CollectedLists = {
    blocked: Set<string>;
    /** App id to the regulate lists it is on, in list id order. */
    regulated: Map<string, PolicyList[]>;
    /** Regulated apps that a role requiring approval regulates. */
    needsApproval: Set<string>;
    /** Gateway site resources the regulate lists route through. */
    gatewayIds: number[];
};

/** Sorts the role's lists into blocked and regulated apps. */
export function collectLists(rows: RoleListRow[]): CollectedLists {
    // Lists in id order, so the first gateway that applies is stable.
    const sorted = [...rows].sort(
        (a, b) => a.list.aiAppListId - b.list.aiAppListId
    );

    const blocked = new Set<string>();
    const regulated = new Map<string, PolicyList[]>();
    const needsApproval = new Set<string>();
    const gatewayIds = new Set<number>();

    for (const { requireApproval, list } of sorted) {
        const isRegulate = list.mode === "regulate";
        if (
            isRegulate &&
            list.routing === "gateway" &&
            list.gatewaySiteResourceId != null
        ) {
            gatewayIds.add(list.gatewaySiteResourceId);
        }
        for (const appId of parseListApps(list.apps)) {
            if (!isRegulate) {
                blocked.add(appId);
                continue;
            }
            const lists = regulated.get(appId) ?? [];
            if (!lists.some((l) => l.aiAppListId === list.aiAppListId)) {
                lists.push(list);
            }
            regulated.set(appId, lists);
            if (requireApproval) needsApproval.add(appId);
        }
    }

    return {
        blocked,
        regulated,
        needsApproval,
        gatewayIds: [...gatewayIds]
    };
}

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

type MergedApp = {
    secrets: AiGuardrailAction | null;
    regex: Map<string, AiPolicyRegexRule>;
    upstream?: { url: string; routes: AiAppUpstreamRoute[] };
};

function hostsOf(app: AiAppDefinition): string[] {
    return app.matchers.flatMap((m) => m.hosts);
}

export type ApprovalDecision = "approved" | "denied" | "pending";

/**
 * The apps of an olm's policy, in catalog order. Blocked apps beat regulated
 * ones; an app regulated by several lists gets the union of their guardrails
 * (secrets on if any list turns it on, the strictest action of each rule).
 * Apps on no list are left out, except that apps sharing a host with a
 * governed app are sent as "allow" so olm can tell their requests apart.
 *
 * @param gateways URL of each gateway site resource the client can reach.
 * @param decisions Latest approval decision per app for the device's user.
 * @param hasUser Whether the device belongs to a user (approvals are per user).
 */
export function buildPolicyApps(
    collected: CollectedLists,
    gateways: Map<number, string>,
    decisions: Map<string, ApprovalDecision>,
    hasUser: boolean
): AiPolicyApp[] {
    const { blocked, regulated, needsApproval } = collected;

    const merged = new Map<string, MergedApp>();
    for (const [appId, lists] of regulated) {
        if (blocked.has(appId)) continue;
        const app = AI_APP_CATALOG.find((a) => a.id === appId);
        const entry: MergedApp = { secrets: null, regex: new Map() };
        for (const list of lists) {
            if (list.secretsEnabled) {
                entry.secrets = entry.secrets
                    ? strictestAction(entry.secrets, list.secretsAction)
                    : list.secretsAction;
            }
            for (const rule of parseListRules(list.regexRules)) {
                addRule(entry.regex, rule);
            }
            // The first list that routes through a gateway this client can
            // reach wins. Otherwise the app is governed on the device.
            if (
                !entry.upstream &&
                list.routing === "gateway" &&
                list.gatewaySiteResourceId != null &&
                app?.upstreamRoutes?.length
            ) {
                const url = gateways.get(list.gatewaySiteResourceId);
                if (url) entry.upstream = { url, routes: app.upstreamRoutes };
            }
        }
        merged.set(appId, entry);
    }

    if (blocked.size === 0 && merged.size === 0) return [];

    const governedHosts = new Set<string>();
    for (const app of AI_APP_CATALOG) {
        if (blocked.has(app.id) || merged.has(app.id)) {
            for (const host of hostsOf(app)) governedHosts.add(host);
        }
    }

    const apps: AiPolicyApp[] = [];
    for (const app of AI_APP_CATALOG) {
        const base = { id: app.id, name: app.name, matchers: app.matchers };
        if (blocked.has(app.id)) {
            apps.push({ ...base, action: "block" });
            continue;
        }
        const entry = merged.get(app.id);
        if (!entry) {
            if (hostsOf(app).some((h) => governedHosts.has(h))) {
                apps.push({ ...base, action: "allow" });
            }
            continue;
        }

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
            apps.push({ ...base, action });
            continue;
        }
        apps.push({
            ...base,
            action,
            inspectPaths: app.inspectPaths,
            guardrails: {
                secrets: entry.secrets ? { action: entry.secrets } : null,
                regex: [...entry.regex.values()]
            },
            ...(entry.upstream ? { upstream: entry.upstream } : {})
        });
    }
    return apps;
}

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

import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
    aiAppLists,
    approvals,
    clients,
    clientSiteResourcesAssociationsCache,
    db,
    Olm,
    orgs,
    roleAiAppLists,
    roleAiGovernance,
    siteResources
} from "@server/db";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";
import {
    getBlockPageUrl,
    getRoleIdsForOlm
} from "@server/lib/dnsBlocklist/resolve";
import {
    buildPolicyApps,
    collectLists,
    type AiPolicyApp,
    type ApprovalDecision
} from "./policy";

export type {
    AiPolicyApp,
    AiPolicyAppAction,
    AiPolicyGuardrails,
    AiPolicyRegexRule
} from "./policy";

export type ResolvedAiPolicy = {
    /** Changes whenever anything below changes; "" for an empty policy. */
    version: string;
    /** In catalog order, which is the order olm tries them in. */
    apps: AiPolicyApp[];
    /** Block page olm redirects browsers to, without parameters. */
    pageUrl: string;
    /** Whether olm reports governance events for the log. */
    logEvents: boolean;
};

export const EMPTY_AI_POLICY: ResolvedAiPolicy = {
    version: "",
    apps: [],
    pageUrl: "",
    logEvents: false
};

async function getAiLogRetentionDays(orgId: string): Promise<number> {
    const [org] = await db
        .select({ days: orgs.settingsLogRetentionDaysAISessions })
        .from(orgs)
        .where(eq(orgs.orgId, orgId))
        .limit(1);
    return org?.days ?? 0;
}

/**
 * Gateway URLs of the inference site resources this client can reach, keyed
 * by site resource id. Access comes from the client's resource association
 * cache, which is what decides what the tunnel lets it reach.
 */
async function getReachableGateways(
    clientId: number,
    siteResourceIds: number[]
): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    if (siteResourceIds.length === 0) return result;
    const rows = await db
        .select({
            siteResourceId: siteResources.siteResourceId,
            fullDomain: siteResources.fullDomain,
            alias: siteResources.alias,
            ssl: siteResources.ssl
        })
        .from(clientSiteResourcesAssociationsCache)
        .innerJoin(
            siteResources,
            eq(
                siteResources.siteResourceId,
                clientSiteResourcesAssociationsCache.siteResourceId
            )
        )
        .where(
            and(
                eq(clientSiteResourcesAssociationsCache.clientId, clientId),
                inArray(
                    clientSiteResourcesAssociationsCache.siteResourceId,
                    siteResourceIds
                ),
                eq(siteResources.mode, "inference"),
                eq(siteResources.enabled, true)
            )
        );
    for (const row of rows) {
        const host = row.fullDomain || row.alias;
        if (!host) continue;
        result.set(
            row.siteResourceId,
            `${row.ssl ? "https" : "http"}://${host}`
        );
    }
    return result;
}

/** Latest decision per app for a user's AI app approvals in an org. */
async function getApprovalDecisions(
    orgId: string,
    userId: string,
    appIds: string[]
): Promise<Map<string, ApprovalDecision>> {
    const result = new Map<string, ApprovalDecision>();
    if (appIds.length === 0) return result;
    const rows = await db
        .select({
            approvalId: approvals.approvalId,
            aiAppId: approvals.aiAppId,
            decision: approvals.decision
        })
        .from(approvals)
        .where(
            and(
                eq(approvals.orgId, orgId),
                eq(approvals.userId, userId),
                eq(approvals.type, "ai_app"),
                inArray(approvals.aiAppId, appIds)
            )
        );
    rows.sort((a, b) => a.approvalId - b.approvalId);
    for (const row of rows) {
        if (row.aiAppId) result.set(row.aiAppId, row.decision);
    }
    return result;
}

/**
 * Computes the AI app policy an olm enforces from the enabled AI governance
 * settings of its roles. See buildPolicyApps for how lists combine.
 */
export async function resolveAiPolicyForOlm(
    olm: Olm
): Promise<ResolvedAiPolicy> {
    if (!olm.clientId) return EMPTY_AI_POLICY;

    const [client] = await db
        .select({ orgId: clients.orgId })
        .from(clients)
        .where(eq(clients.clientId, olm.clientId))
        .limit(1);
    if (!client) return EMPTY_AI_POLICY;
    const orgId = client.orgId;

    const licensed = await isLicensedOrSubscribed(
        orgId,
        tierMatrix[TierFeature.AiGovernance]
    );
    if (!licensed) return EMPTY_AI_POLICY;

    const roleIds = await getRoleIdsForOlm(olm, orgId);
    if (roleIds.length === 0) return EMPTY_AI_POLICY;

    const rows = await db
        .select({
            roleId: roleAiGovernance.roleId,
            requireApproval: roleAiGovernance.requireApproval,
            list: aiAppLists
        })
        .from(roleAiGovernance)
        .innerJoin(
            roleAiAppLists,
            eq(roleAiAppLists.roleId, roleAiGovernance.roleId)
        )
        .innerJoin(
            aiAppLists,
            eq(aiAppLists.aiAppListId, roleAiAppLists.aiAppListId)
        )
        .where(
            and(
                inArray(roleAiGovernance.roleId, roleIds),
                eq(roleAiGovernance.enabled, true),
                eq(aiAppLists.orgId, orgId)
            )
        );
    if (rows.length === 0) return EMPTY_AI_POLICY;

    const collected = collectLists(rows);
    const [gateways, decisions] = await Promise.all([
        getReachableGateways(olm.clientId, collected.gatewayIds),
        olm.userId
            ? getApprovalDecisions(orgId, olm.userId, [
                  ...collected.needsApproval
              ])
            : Promise.resolve(new Map<string, ApprovalDecision>())
    ]);

    const apps = buildPolicyApps(collected, gateways, decisions, !!olm.userId);
    if (apps.length === 0) return EMPTY_AI_POLICY;

    const policy = {
        apps,
        pageUrl: getBlockPageUrl(orgId),
        logEvents: (await getAiLogRetentionDays(orgId)) !== 0
    };
    const version = createHash("sha256")
        .update(JSON.stringify(policy))
        .digest("hex")
        .slice(0, 16);

    return { version, ...policy };
}

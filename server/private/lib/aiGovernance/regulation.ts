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

import { and, eq, inArray } from "drizzle-orm";
import {
    approvals,
    clientSiteResourcesAssociationsCache,
    db,
    Olm,
    siteResources
} from "@server/db";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";
import type {
    CollectedLists,
    PolicyGuardrail,
    RegulatedApp
} from "@server/lib/aiGovernance/policy";
import { buildRegulatedApps, type ApprovalDecision } from "./regulate";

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
 * What each app on the olm's regulate lists gets: guardrails, gateway routing
 * and approval state. Empty when the org may not regulate apps.
 *
 * @param guardrails The guardrails of the olm user's roles.
 */
export async function resolveRegulatedApps(
    olm: Olm,
    orgId: string,
    collected: CollectedLists,
    guardrails: PolicyGuardrail[]
): Promise<Map<string, RegulatedApp>> {
    if (collected.regulated.size === 0 || !olm.clientId) return new Map();

    const [licensed, secretsDetection] = await Promise.all([
        isLicensedOrSubscribed(orgId, tierMatrix[TierFeature.AiGovernance]),
        isLicensedOrSubscribed(
            orgId,
            tierMatrix[TierFeature.AiSecretsDetection]
        )
    ]);
    if (!licensed) return new Map();

    const [gateways, decisions] = await Promise.all([
        getReachableGateways(olm.clientId, collected.gatewayIds),
        olm.userId
            ? getApprovalDecisions(orgId, olm.userId, [
                  ...collected.needsApproval
              ])
            : Promise.resolve(new Map<string, ApprovalDecision>())
    ]);

    return buildRegulatedApps(
        collected,
        guardrails,
        gateways,
        decisions,
        !!olm.userId,
        { secretsDetection }
    );
}

export type RegulateListSettings = {
    routing: "device" | "gateway";
    gatewaySiteResourceId: number | null;
};

/**
 * Why apps can't be regulated with these settings, or null. Checks the org's
 * license for regulation, and that a gateway is an inference site resource of
 * the same org.
 */
export async function checkRegulateListSettings(
    orgId: string,
    settings: RegulateListSettings
): Promise<string | null> {
    const licensed = await isLicensedOrSubscribed(
        orgId,
        tierMatrix[TierFeature.AiGovernance]
    );
    if (!licensed) {
        return "Regulating AI apps requires a license or subscription";
    }

    if (settings.routing === "gateway") {
        if (settings.gatewaySiteResourceId == null) {
            return "Select an AI gateway resource to route through";
        }
        const [gateway] = await db
            .select({ mode: siteResources.mode })
            .from(siteResources)
            .where(
                and(
                    eq(
                        siteResources.siteResourceId,
                        settings.gatewaySiteResourceId
                    ),
                    eq(siteResources.orgId, orgId)
                )
            )
            .limit(1);
        if (!gateway || gateway.mode !== "inference") {
            return "The gateway must be an AI gateway resource";
        }
    }

    return null;
}

export type AiGuardrailSettings = {
    secretsEnabled: boolean;
};

/**
 * Why a guardrail can't be saved with these settings, or null. Guardrails
 * need the org's license for AI governance, and secrets detection its own.
 */
export async function checkAiGuardrailSettings(
    orgId: string,
    settings: AiGuardrailSettings
): Promise<string | null> {
    const licensed = await isLicensedOrSubscribed(
        orgId,
        tierMatrix[TierFeature.AiGovernance]
    );
    if (!licensed) {
        return "AI guardrails require a license or subscription";
    }

    if (settings.secretsEnabled) {
        const secretsLicensed = await isLicensedOrSubscribed(
            orgId,
            tierMatrix[TierFeature.AiSecretsDetection]
        );
        if (!secretsLicensed) {
            return "Secrets detection requires a license or subscription";
        }
    }

    return null;
}

/**
 * Why a role can't require approval for its AI apps, or null. Approval needs
 * the org's license for AI governance. Turning it off is always allowed, so
 * only call this when it's being turned on.
 */
export async function checkAiAppApprovalSettings(
    orgId: string
): Promise<string | null> {
    const licensed = await isLicensedOrSubscribed(
        orgId,
        tierMatrix[TierFeature.AiGovernance]
    );
    if (!licensed) {
        return "Requiring approval for AI apps requires a license or subscription";
    }
    return null;
}

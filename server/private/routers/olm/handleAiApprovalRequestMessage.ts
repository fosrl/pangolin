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

import { Olm, approvals, clients, db } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { and, eq } from "drizzle-orm";
import logger from "@server/logger";
import { isAiAppId } from "@app/lib/aiAppCatalog";
import { pushPoliciesForUser } from "@server/lib/olmPolicies";
import { resolveAiPolicyForOlm } from "@server/lib/aiGovernance/resolve";
import { notifyApprovalRequested } from "#private/lib/approvals/notifyApprovalRequested";

/**
 * olm/ai/approval/request: {appId}. Sent the first time a user opens a
 * regulated app that needs approval. Creates one pending approval per user
 * and app; the policy pushed back tells every device of the user that it is
 * pending.
 */
export const handleAiApprovalRequestMessage: MessageHandler = async (
    context
) => {
    const { message, client } = context;
    const olm = client as Olm;

    if (!olm?.clientId || !olm.userId) return;
    const appId = message.data?.appId;
    if (typeof appId !== "string" || !isAiAppId(appId)) {
        logger.warn("AI approval request with an unknown app");
        return;
    }

    const [clientRow] = await db
        .select({ orgId: clients.orgId })
        .from(clients)
        .where(eq(clients.clientId, olm.clientId))
        .limit(1);
    if (!clientRow) return;
    const orgId = clientRow.orgId;

    // Only apps the current policy says still need asking for. This also
    // keeps a client from creating approvals for apps it isn't governed on.
    const policy = await resolveAiPolicyForOlm(olm);
    const app = policy.apps.find((a) => a.id === appId);
    if (!app || app.action !== "request") {
        await pushPoliciesForUser(orgId, olm.userId);
        return;
    }

    const userId = olm.userId;
    const created = await db.transaction(async (trx) => {
        const [existing] = await trx
            .select({ approvalId: approvals.approvalId })
            .from(approvals)
            .where(
                and(
                    eq(approvals.orgId, orgId),
                    eq(approvals.userId, userId),
                    eq(approvals.type, "ai_app"),
                    eq(approvals.aiAppId, appId),
                    eq(approvals.decision, "pending")
                )
            )
            .limit(1);
        if (existing) return false;

        // Not tied to the device: the approval covers all of the user's
        // devices and should outlive this one.
        await trx.insert(approvals).values({
            timestamp: Math.floor(Date.now() / 1000),
            orgId,
            userId,
            clientId: null,
            type: "ai_app",
            aiAppId: appId,
            decision: "pending"
        });
        return true;
    });

    if (created) {
        notifyApprovalRequested({
            type: "ai_app",
            orgId,
            userId,
            aiAppId: appId
        });
    }

    await pushPoliciesForUser(orgId, userId);
};

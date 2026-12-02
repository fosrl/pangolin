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

import { and, eq, isNotNull, or } from "drizzle-orm";
import { db, orgs, roles, userOrgRoles, userOrgs, users } from "@server/db";
import { sendEmail } from "@server/emails";
import ApprovalRequested from "@server/emails/templates/ApprovalRequested";
import config from "@server/lib/config";
import logger from "@server/logger";
import { getAiApp } from "@app/lib/aiAppCatalog";

export type ApprovalRequest =
    | { type: "user_device"; orgId: string; userId: string; deviceName: string }
    | { type: "ai_app"; orgId: string; userId: string; aiAppId: string };

/** Email addresses of the org's owner and the members of its admin roles. */
async function getAdminEmails(orgId: string): Promise<string[]> {
    const owners = await db
        .select({ email: users.email })
        .from(userOrgs)
        .innerJoin(users, eq(users.userId, userOrgs.userId))
        .where(
            and(
                eq(userOrgs.orgId, orgId),
                eq(userOrgs.isOwner, true),
                isNotNull(users.email)
            )
        );
    const admins = await db
        .select({ email: users.email })
        .from(userOrgRoles)
        .innerJoin(roles, eq(roles.roleId, userOrgRoles.roleId))
        .innerJoin(users, eq(users.userId, userOrgRoles.userId))
        .where(
            and(
                eq(userOrgRoles.orgId, orgId),
                eq(roles.isAdmin, true),
                isNotNull(users.email)
            )
        );
    const emails = new Set<string>();
    for (const row of [...owners, ...admins]) {
        if (row.email) emails.add(row.email.toLowerCase());
    }
    return [...emails];
}

async function sendApprovalEmails(request: ApprovalRequest): Promise<void> {
    const [org] = await db
        .select({ name: orgs.name, enabled: orgs.approvalEmailsEnabled })
        .from(orgs)
        .where(eq(orgs.orgId, request.orgId))
        .limit(1);
    if (!org || !org.enabled) return;

    const [requester] = await db
        .select({
            name: users.name,
            email: users.email,
            username: users.username
        })
        .from(users)
        .where(eq(users.userId, request.userId))
        .limit(1);
    const requesterLabel =
        requester?.name || requester?.email || requester?.username || "A user";

    const recipients = await getAdminEmails(request.orgId);
    if (recipients.length === 0) return;

    const baseUrl = config.getRawConfig().app.dashboard_url!.replace(/\/$/, "");
    const approvalsLink = `${baseUrl}/${request.orgId}/settings/access/approvals`;
    const from = config.getNoReplyEmail();

    const appName =
        request.type === "ai_app"
            ? (getAiApp(request.aiAppId)?.name ?? request.aiAppId)
            : undefined;
    const subject =
        request.type === "ai_app"
            ? `Approval requested: ${appName} in ${org.name}`
            : `Approval requested: new device in ${org.name}`;

    // One email per admin, so one bad address doesn't stop the rest.
    for (const to of recipients) {
        try {
            await sendEmail(
                ApprovalRequested({
                    type: request.type,
                    orgName: org.name,
                    requester: requesterLabel,
                    deviceName:
                        request.type === "user_device"
                            ? request.deviceName
                            : undefined,
                    appName,
                    approvalsLink
                }),
                { from, to, subject }
            );
        } catch (error) {
            logger.error(
                `Failed to send approval request email to "${to}" for org ${request.orgId}:`,
                error
            );
        }
    }
}

/**
 * Emails the org's admins that an approval is waiting, unless the org turned
 * approval emails off. Runs in the background and never throws, so callers
 * can fire it after creating the approval.
 */
export function notifyApprovalRequested(request: ApprovalRequest): void {
    sendApprovalEmails(request).catch((error) =>
        logger.error(
            `Failed to send approval request emails for org ${request.orgId}:`,
            error
        )
    );
}

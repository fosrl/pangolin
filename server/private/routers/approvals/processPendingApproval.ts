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

import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";

import { approvals, clients, db, type Approval } from "@server/db";
import response from "@server/lib/response";
import { and, eq, or, type InferInsertModel } from "drizzle-orm";
import { pushPoliciesForUser } from "@server/lib/olmPolicies";
import type { NextFunction, Request, Response } from "express";
import { OpenAPITags, registry } from "@server/openApi";

const paramsSchema = z.strictObject({
    orgId: z.string(),
    approvalId: z.coerce.number().int().positive()
});

const bodySchema = z.strictObject({
    decision: z.enum(["approved", "denied"])
});

export type ProcessApprovalResponse = Approval;

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/approvals/{approvalId}",
    description: "Approve or deny a pending device approval request.",
    tags: [OpenAPITags.Approval],
    request: {
        params: paramsSchema,
        body: {
            content: {
                "application/json": {
                    schema: bodySchema
                }
            }
        }
    },
    responses: {
        200: { description: "Successful response" }
    }
});

export async function processPendingApproval(
    req: Request,
    res: Response,
    next: NextFunction
) {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = bodySchema.safeParse(req.body);

        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId, approvalId } = parsedParams.data;
        const updateData = parsedBody.data;

        // Device approvals are decided once. AI app approvals can also be
        // changed afterwards, to revoke an app or let a denied one through.
        const decidable = or(
            eq(approvals.decision, "pending"),
            eq(approvals.type, "ai_app")
        );

        const approval = await db
            .select()
            .from(approvals)
            .where(
                and(
                    eq(approvals.approvalId, approvalId),
                    eq(approvals.orgId, orgId),
                    decidable
                )
            )
            .limit(1);

        if (approval.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Pending Approval with ID ${approvalId} not found`
                )
            );
        }

        const [updatedApproval] = await db
            .update(approvals)
            .set(updateData)
            .where(
                and(
                    eq(approvals.approvalId, approvalId),
                    eq(approvals.orgId, orgId),
                    decidable
                )
            )
            .returning();

        if (!updatedApproval) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Pending Approval with ID ${approvalId} not found`
                )
            );
        }

        // Update user device approval state too
        if (
            updatedApproval.type === "user_device" &&
            updatedApproval.clientId
        ) {
            const updateDataBody: Partial<InferInsertModel<typeof clients>> = {
                approvalState: updateData.decision
            };

            if (updateData.decision === "denied") {
                updateDataBody.blocked = true;
            }

            await db
                .update(clients)
                .set(updateDataBody)
                .where(
                    and(
                        eq(clients.clientId, updatedApproval.clientId),
                        eq(clients.orgId, orgId)
                    )
                );
        }

        // The user's devices unblock or block the app right away.
        if (updatedApproval.type === "ai_app" && updatedApproval.userId) {
            await pushPoliciesForUser(orgId, updatedApproval.userId);
        }

        return response(res, {
            data: updatedApproval,
            success: true,
            error: false,
            message: "Approval updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

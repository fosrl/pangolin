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

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, roleAiAppLists, roleAiGovernance, roles } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { eq } from "drizzle-orm";
import { pushPoliciesForRoles } from "@server/lib/olmPolicies";
import {
    allAiAppListsBelongToOrg,
    setRoleAiAppListIds
} from "#private/lib/aiGovernance/lists";
import type {
    GetRoleAiGovernanceResponse,
    UpdateRoleAiGovernanceResponse
} from "@server/routers/aiGovernance/types";

const roleParamsSchema = z.strictObject({
    roleId: z.coerce.number<string>().int().positive()
});

const bodySchema = z.strictObject({
    enabled: z.boolean(),
    requireApproval: z.boolean(),
    listIds: z.array(z.number().int().positive()).max(500)
});

function badRequest(error: z.ZodError) {
    return createHttpError(HttpCode.BAD_REQUEST, fromError(error).toString());
}

registry.registerPath({
    method: "get",
    path: "/role/{roleId}/ai-governance",
    description:
        "Get the AI app governance applied to a role's members: whether it is on, whether regulated apps need approval, and the AI app lists it uses.",
    tags: [OpenAPITags.Role],
    request: { params: roleParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getRoleAiGovernance(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = roleParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { roleId } = parsedParams.data;

        const [row] = await db
            .select()
            .from(roleAiGovernance)
            .where(eq(roleAiGovernance.roleId, roleId))
            .limit(1);
        const lists = await db
            .select({ aiAppListId: roleAiAppLists.aiAppListId })
            .from(roleAiAppLists)
            .where(eq(roleAiAppLists.roleId, roleId));

        return response<GetRoleAiGovernanceResponse>(res, {
            data: {
                enabled: row?.enabled ?? false,
                requireApproval: row?.requireApproval ?? false,
                listIds: lists.map((l) => l.aiAppListId)
            },
            success: true,
            error: false,
            message: "Role AI governance retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "post",
    path: "/role/{roleId}/ai-governance",
    description: "Update the AI app governance applied to a role's members.",
    tags: [OpenAPITags.Role],
    request: {
        params: roleParamsSchema,
        body: { content: { "application/json": { schema: bodySchema } } }
    },
    responses: { 200: { description: "Successful response" } }
});

export async function updateRoleAiGovernance(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = roleParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { roleId } = parsedParams.data;
        const { enabled, requireApproval } = parsedBody.data;
        const listIds = [...new Set(parsedBody.data.listIds)];

        const [role] = await db
            .select({ roleId: roles.roleId, orgId: roles.orgId })
            .from(roles)
            .where(eq(roles.roleId, roleId))
            .limit(1);
        if (!role) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Role with ID ${roleId} not found`
                )
            );
        }

        if (!(await allAiAppListsBelongToOrg(role.orgId, listIds))) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "One or more AI app lists do not exist in this organization"
                )
            );
        }

        await db.transaction(async (trx) => {
            const values = { enabled, requireApproval };
            await trx
                .insert(roleAiGovernance)
                .values({ roleId, orgId: role.orgId, ...values })
                .onConflictDoUpdate({
                    target: roleAiGovernance.roleId,
                    set: values
                });
            await setRoleAiAppListIds(trx, roleId, listIds);
        });

        await pushPoliciesForRoles(role.orgId, [roleId]);

        return response<UpdateRoleAiGovernanceResponse>(res, {
            data: { enabled, requireApproval, listIds },
            success: true,
            error: false,
            message: "Role AI governance updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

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
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import type { DevicePosturePolicy } from "@server/lib/devicePostureChecks";
import { getDevicePosturePolicy as loadPolicy } from "#private/lib/devicePosture";
import { orgParamsSchema, policyResponseSchema } from "./validation";

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/device-posture",
    description:
        "Get what an organization requires of user devices before they can connect, per operating system.",
    tags: [OpenAPITags.Org],
    request: { params: orgParamsSchema },
    responses: createApiSuccessResponses(policyResponseSchema)
});

export async function getDevicePosturePolicy(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const policy = await loadPolicy(parsedParams.data.orgId);
        if (!policy) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Organization not found")
            );
        }

        return response<DevicePosturePolicy>(res, {
            data: policy,
            success: true,
            error: false,
            message: "Device posture policy retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

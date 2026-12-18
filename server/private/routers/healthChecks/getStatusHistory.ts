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
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { db, targetHealthCheck } from "@server/db";
import { and, eq } from "drizzle-orm";
import {
    getCachedStatusHistory,
    statusHistoryQuerySchema,
    StatusHistoryResponse
} from "@server/lib/statusHistory";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";

const healthCheckParamsSchema = z.object({
    orgId: z.string().nonempty(),
    healthCheckId: z
        .string()
        .transform(Number)
        .pipe(z.number().int().positive())
});

const statusHistoryResponseSchema = z.object({
    entityType: z.string(),
    entityId: z.number(),
    days: z.array(
        z.object({
            date: z.string(),
            uptimePercent: z.number(),
            totalDowntimeSeconds: z.number(),
            downtimeWindows: z.array(
                z.object({
                    start: z.number(),
                    end: z.number().nullable(),
                    status: z.string()
                })
            ),
            status: z.enum(["good", "degraded", "bad", "no_data", "unknown"])
        })
    ),
    overallUptimePercent: z.number(),
    totalDowntimeSeconds: z.number()
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/health-check/{healthCheckId}/status-history",
    description:
        "Get a health check's uptime history: one bucket per day with its uptime and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.HealthCheck],
    request: {
        params: z.object({
            orgId: z.string(),
            healthCheckId: z.string()
        }),
        query: statusHistoryQuerySchema
    },
    responses: createApiSuccessResponses(statusHistoryResponseSchema)
});

export async function getHealthCheckStatusHistory(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = healthCheckParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }
        const parsedQuery = statusHistoryQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }

        const { orgId, healthCheckId } = parsedParams.data;

        const [healthCheck] = await db
            .select({ id: targetHealthCheck.targetHealthCheckId })
            .from(targetHealthCheck)
            .where(
                and(
                    eq(targetHealthCheck.targetHealthCheckId, healthCheckId),
                    eq(targetHealthCheck.orgId, orgId)
                )
            )
            .limit(1);
        if (!healthCheck) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Health check with ID ${healthCheckId} not found`
                )
            );
        }

        const entityType = "health_check";
        const entityId = healthCheckId;
        const { days, tzOffsetMinutes } = parsedQuery.data;

        const data = await getCachedStatusHistory(
            entityType,
            entityId,
            days,
            tzOffsetMinutes
        );

        return response<StatusHistoryResponse>(res, {
            data,
            success: true,
            error: false,
            message: "Status history retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

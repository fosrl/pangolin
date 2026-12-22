import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import {
    getCachedStatusHistory,
    statusHistoryQuerySchema,
    StatusHistoryResponse
} from "@server/lib/statusHistory";
import { OpenAPITags, registry } from "@server/openApi";

const resourceParamsSchema = z.object({
    resourceId: z.string().transform((v) => parseInt(v, 10))
});

registry.registerPath({
    method: "get",
    path: "/resource/{resourceId}/status-history",
    description:
        "Get a public resource's health history, from its targets' health checks. Each day has its uptime percentage and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: z.object({ resourceId: z.string() }),
        query: statusHistoryQuerySchema
    },
    responses: {
        200: { description: "Successful response" }
    }
});

registry.registerPath({
    method: "get",
    path: "/public-resource/{resourceId}/status-history",
    description:
        "Get a public resource's health history, from its targets' health checks. Each day has its uptime percentage and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: z.object({ resourceId: z.string() }),
        query: statusHistoryQuerySchema
    },
    responses: {
        200: { description: "Successful response" }
    }
});

export async function getResourceStatusHistory(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = resourceParamsSchema.safeParse(req.params);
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

        const entityType = "resource";
        const entityId = parsedParams.data.resourceId;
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

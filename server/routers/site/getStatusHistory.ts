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

const siteParamsSchema = z.object({
    siteId: z.string().transform((v) => parseInt(v, 10))
});

registry.registerPath({
    method: "get",
    path: "/site/{siteId}/status-history",
    description:
        "Get a site's online/offline history. Each day has its uptime percentage and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.Site],
    request: {
        params: z.object({ siteId: z.string() }),
        query: statusHistoryQuerySchema
    },
    responses: {
        200: { description: "Successful response" }
    }
});

export async function getSiteStatusHistory(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = siteParamsSchema.safeParse(req.params);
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

        const entityType = "site";
        const entityId = parsedParams.data.siteId;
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

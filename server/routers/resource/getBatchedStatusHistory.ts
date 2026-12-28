import response from "@server/lib/response";
import {
    getBatchedStatusHistory,
    type BatchedStatusHistoryResponse
} from "@server/lib/statusHistory";
import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";

const orgParamsSchema = z.object({
    orgId: z.string().nonempty()
});

const resourceIdParamsSchema = z.object({
    days: z
        .string()
        .optional()
        .transform((v) => (v ? parseInt(v, 10) : 90)),
    // Minutes to add to UTC to get the requesting client's local time
    // (e.g. Australia/Sydney standard time is 600). Optional and
    // defaults to 0 (UTC) so older clients keep the prior behavior.
    tzOffsetMinutes: z
        .string()
        .optional()
        .transform((v) => (v ? parseInt(v, 10) : 0)),
    resourceIds: z
        .preprocess((val) => {
            if (val === undefined || val === null || val === "") {
                return undefined;
            }
            const raw = Array.isArray(val) ? val : [val];
            const nums = raw
                .map((v) =>
                    typeof v === "string" ? parseInt(v, 10) : Number(v)
                )
                .filter((n) => Number.isInteger(n) && n > 0);
            const unique = [...new Set(nums)];
            return unique.length ? unique : undefined;
        }, z.array(z.number().int().positive()))
        .openapi({
            description: "Filter by resourceIds (repeat query param)"
        })
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/resource-status-histories",
    description:
        "Get the health history of several public resources of an organization at once, keyed by resource ID. Repeat `resourceIds` for each resource. Each day has its uptime percentage and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: orgParamsSchema,
        query: resourceIdParamsSchema
    },
    responses: {
        200: { description: "Successful response" }
    }
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/public-resource-status-histories",
    description:
        "Get the health history of several public resources of an organization at once, keyed by resource ID. Repeat `resourceIds` for each resource. Each day has its uptime percentage and downtime windows. `days` defaults to 90 (max 365); `tzOffsetMinutes` shifts day boundaries to the caller's time zone.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: orgParamsSchema,
        query: resourceIdParamsSchema
    },
    responses: {
        200: { description: "Successful response" }
    }
});

export async function getBatchedResourceStatusHistory(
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
        const { orgId } = parsedParams.data;

        const parsedQuery = resourceIdParamsSchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }

        const entityType = "resource";
        const { days, resourceIds, tzOffsetMinutes } = parsedQuery.data;

        const data = await getBatchedStatusHistory(
            orgId,
            entityType,
            resourceIds,
            days,
            tzOffsetMinutes
        );

        return response<BatchedStatusHistoryResponse>(res, {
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

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiGuardrails, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { asc, eq } from "drizzle-orm";
import { toAiGuardrailView } from "@server/lib/aiGovernance/guardrails";
import type { ListAiGuardrailsResponse } from "@server/routers/aiGuardrail/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const listSchema = z.object({
    pageSize: z.coerce
        .number<string>()
        .int()
        .positive()
        .optional()
        .catch(20)
        .default(20)
        .openapi({
            type: "integer",
            default: 20,
            description: "Number of items per page"
        }),
    page: z.coerce
        .number<string>()
        .int()
        .min(0)
        .optional()
        .catch(1)
        .default(1)
        .openapi({
            type: "integer",
            default: 1,
            description: "Page number to retrieve"
        })
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/ai-guardrails",
    description: "List the AI guardrails of an organization, for every scope.",
    tags: [OpenAPITags.AiGuardrail],
    request: { params: paramsSchema, query: listSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function listAiGuardrails(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedQuery = listSchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const { pageSize, page } = parsedQuery.data;

        const [total, rows] = await Promise.all([
            db.$count(aiGuardrails, eq(aiGuardrails.orgId, orgId)),
            db
                .select()
                .from(aiGuardrails)
                .where(eq(aiGuardrails.orgId, orgId))
                .orderBy(asc(aiGuardrails.guardrailId))
                .limit(pageSize)
                .offset(pageSize * (page - 1))
        ]);

        return response<ListAiGuardrailsResponse>(res, {
            data: {
                guardrails: rows.map(toAiGuardrailView),
                pagination: { total, pageSize, page }
            },
            success: true,
            error: false,
            message: "AI guardrails retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiGuardrails, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { eq } from "drizzle-orm";
import { toAiGuardrailView } from "@server/lib/aiGovernance/guardrails";
import type { GetAiGuardrailResponse } from "@server/routers/aiGuardrail/types";

const paramsSchema = z.strictObject({
    guardrailId: z.coerce.number().int().positive()
});

registry.registerPath({
    method: "get",
    path: "/ai-guardrail/{guardrailId}",
    description: "Get AI guardrails by ID.",
    tags: [OpenAPITags.AiGuardrail],
    request: { params: paramsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getAiGuardrail(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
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
        const { guardrailId } = parsedParams.data;

        const [guardrail] =
            req.aiGuardrail && req.aiGuardrail.guardrailId === guardrailId
                ? [req.aiGuardrail]
                : await db
                      .select()
                      .from(aiGuardrails)
                      .where(eq(aiGuardrails.guardrailId, guardrailId))
                      .limit(1);
        if (!guardrail) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `AI guardrail with ID ${guardrailId} not found`
                )
            );
        }

        return response<GetAiGuardrailResponse>(res, {
            data: { guardrail: toAiGuardrailView(guardrail) },
            success: true,
            error: false,
            message: "AI guardrail retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

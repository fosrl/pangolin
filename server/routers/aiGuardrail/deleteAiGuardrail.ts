import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiGuardrails, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import {
    createApiSuccessResponses,
    NullDataSchema
} from "@server/lib/openapi/createApiResponseSchema";
import { eq } from "drizzle-orm";
import { pushPoliciesForRoles } from "@server/lib/olmPolicies";

const paramsSchema = z.strictObject({
    guardrailId: z.coerce.number().int().positive()
});

registry.registerPath({
    method: "delete",
    path: "/ai-guardrail/{guardrailId}",
    description: "Delete AI guardrails.",
    tags: [OpenAPITags.AiGuardrail],
    request: { params: paramsSchema },
    responses: createApiSuccessResponses(NullDataSchema)
});

export async function deleteAiGuardrail(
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

        const [deleted] = await db
            .delete(aiGuardrails)
            .where(eq(aiGuardrails.guardrailId, guardrailId))
            .returning({
                orgId: aiGuardrails.orgId,
                roleId: aiGuardrails.roleId
            });
        if (!deleted) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `AI guardrail with ID ${guardrailId} not found`
                )
            );
        }

        if (deleted.roleId !== null) {
            await pushPoliciesForRoles(deleted.orgId, [deleted.roleId]);
        }

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "AI guardrail deleted successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

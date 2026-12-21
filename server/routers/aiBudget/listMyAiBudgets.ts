import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { listMyAiBudgets as listMyAiBudgetsForUser } from "@server/lib/myAiBudgets";
import type { ListMyAiBudgetsResponse } from "@server/routers/aiBudget/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/my-ai-budgets",
    description:
        "List the AI budgets on the signed-in user's own virtual API keys and roles, with current usage, and how much more each key can use before a hard budget blocks it. Role budget usage is shared by every member of the role.",
    tags: [OpenAPITags.AiBudget],
    request: {
        params: paramsSchema
    },
    responses: {
        200: {
            description: "Successful response"
        }
    }
});

export async function listMyAiBudgets(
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

        const { orgId } = parsedParams.data;
        const userId = req.user?.userId;

        if (!userId) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
            );
        }

        if (orgId !== req.userOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        const data = await listMyAiBudgetsForUser(orgId, userId);

        return response<ListMyAiBudgetsResponse>(res, {
            data,
            success: true,
            error: false,
            message: "AI budgets retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

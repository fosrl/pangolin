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
import type { ListAiGuardrailsByScopeResponse } from "@server/routers/aiGuardrail/types";

// GET .../ai-guardrails for one scope. Access is checked by the scope's own
// middleware (verifyRoleAccess and so on), like the scoped budget lists. A
// scope has at most one guardrail, so these aren't paginated.

type ScopeRoute = {
    /** Every path the route is served at, for OpenAPI. */
    paths: string[];
    param: string;
    column:
        | typeof aiGuardrails.providerId
        | typeof aiGuardrails.modelId
        | typeof aiGuardrails.resourceId
        | typeof aiGuardrails.siteResourceId
        | typeof aiGuardrails.roleId
        | typeof aiGuardrails.virtualApiKeyId;
    numeric: boolean;
    description: string;
};

function scopedList(route: ScopeRoute) {
    const paramsSchema = z.strictObject({
        [route.param]: route.numeric
            ? z.coerce.number().int().positive()
            : z.string().nonempty()
    });

    for (const path of route.paths) {
        registry.registerPath({
            method: "get",
            path,
            description: route.description,
            tags: [OpenAPITags.AiGuardrail],
            request: { params: paramsSchema },
            responses: { 200: { description: "Successful response" } }
        });
    }

    return async function (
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
            const id = parsedParams.data[route.param] as number | string;

            const rows = await db
                .select()
                .from(aiGuardrails)
                .where(eq(route.column, id as never));

            return response<ListAiGuardrailsByScopeResponse>(res, {
                data: { guardrails: rows.map(toAiGuardrailView) },
                success: true,
                error: false,
                message: "AI guardrails retrieved successfully",
                status: HttpCode.OK
            });
        } catch (error) {
            logger.error(error);
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "An error occurred"
                )
            );
        }
    };
}

export const listAiGuardrailsForProvider = scopedList({
    paths: ["/ai-provider/{providerId}/ai-guardrails"],
    param: "providerId",
    column: aiGuardrails.providerId,
    numeric: true,
    description: "List the AI guardrails of an AI provider."
});

export const listAiGuardrailsForModel = scopedList({
    paths: ["/ai-model/{modelId}/ai-guardrails"],
    param: "modelId",
    column: aiGuardrails.modelId,
    numeric: true,
    description: "List the AI guardrails of an AI model."
});

export const listAiGuardrailsForResource = scopedList({
    paths: [
        "/resource/{resourceId}/ai-guardrails",
        "/public-resource/{resourceId}/ai-guardrails"
    ],
    param: "resourceId",
    column: aiGuardrails.resourceId,
    numeric: true,
    description: "List the AI guardrails of a public resource."
});

export const listAiGuardrailsForSiteResource = scopedList({
    paths: [
        "/site-resource/{siteResourceId}/ai-guardrails",
        "/private-resource/{siteResourceId}/ai-guardrails"
    ],
    param: "siteResourceId",
    column: aiGuardrails.siteResourceId,
    numeric: true,
    description: "List the AI guardrails of a private resource."
});

export const listAiGuardrailsForRole = scopedList({
    paths: ["/role/{roleId}/ai-guardrails"],
    param: "roleId",
    column: aiGuardrails.roleId,
    numeric: true,
    description:
        "List the AI guardrails of a role. Devices enforce the guardrails of their user's roles on regulated AI apps."
});

export const listAiGuardrailsForVirtualApiKey = scopedList({
    paths: ["/virtual-api-key/{virtualApiKeyId}/ai-guardrails"],
    param: "virtualApiKeyId",
    column: aiGuardrails.virtualApiKeyId,
    numeric: false,
    description: "List the AI guardrails of a virtual API key."
});

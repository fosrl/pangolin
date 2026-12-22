import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, resources, resourceAiModels, aiModels } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { AiModelSelectionSchema } from "@server/routers/aiProvider/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";

const listResourceAiModelsParamsSchema = z.strictObject({
    resourceId: z.coerce.number().int().positive()
});

async function query(resourceId: number) {
    return await db
        .select({
            modelId: aiModels.modelId,
            modelKey: aiModels.modelKey,
            name: aiModels.name,
            providerId: aiModels.providerId,
            enabled: aiModels.enabled,
            listType: resourceAiModels.listType
        })
        .from(resourceAiModels)
        .innerJoin(aiModels, eq(resourceAiModels.modelId, aiModels.modelId))
        .where(eq(resourceAiModels.resourceId, resourceId));
}

export type ListResourceAiModelsResponse = z.infer<
    typeof ListResourceAiModelsResponseDataSchema
>;

const ListResourceAiModelsResponseDataSchema = z.object({
    models: z.array(AiModelSelectionSchema)
});

registry.registerPath({
    method: "get",
    path: "/resource/{resourceId}/ai-models",
    description:
        "List the models this resource has selected from its select-mode providers' allow/block lists. Providers in inherit mode are not represented here; they use their own lists.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: listResourceAiModelsParamsSchema
    },
    responses: createApiSuccessResponses(ListResourceAiModelsResponseDataSchema)
});

registry.registerPath({
    method: "get",
    path: "/public-resource/{resourceId}/ai-models",
    description:
        "List the models this resource has selected from its select-mode providers' allow/block lists. Providers in inherit mode are not represented here; they use their own lists.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: listResourceAiModelsParamsSchema
    },
    responses: createApiSuccessResponses(ListResourceAiModelsResponseDataSchema)
});

export async function listResourceAiModels(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listResourceAiModelsParamsSchema.safeParse(
            req.params
        );
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { resourceId } = parsedParams.data;

        const [resource] = await db
            .select()
            .from(resources)
            .where(eq(resources.resourceId, resourceId))
            .limit(1);

        if (!resource) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Resource not found")
            );
        }

        const models = await query(resourceId);

        return response<ListResourceAiModelsResponse>(res, {
            data: { models },
            success: true,
            error: false,
            message: "Resource AI models retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

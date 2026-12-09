import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, sites } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { generateSiteBlueprintYaml } from "@server/lib/blueprints/exportResourceBlueprint";

const exportSiteBlueprintSchema = z.strictObject({
    siteId: z.coerce.number().int().positive()
});

export type ExportSiteBlueprintResponse = z.infer<
    typeof ExportSiteBlueprintResponseDataSchema
>;

const ExportSiteBlueprintResponseDataSchema = z.object({
    name: z.string().openapi({
        description: "Suggested name for the blueprint (the site nice ID)."
    }),
    contents: z.string().openapi({
        description:
            "Blueprint YAML that recreates every public and private resource on this site."
    })
});

registry.registerPath({
    method: "get",
    path: "/site/{siteId}/blueprint",
    description:
        "Generate a blueprint YAML that recreates every public and private resource on this site.",
    tags: [OpenAPITags.Site, OpenAPITags.Blueprint],
    request: {
        params: exportSiteBlueprintSchema
    },
    responses: createApiSuccessResponses(ExportSiteBlueprintResponseDataSchema)
});

export async function exportSiteBlueprint(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = exportSiteBlueprintSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { siteId } = parsedParams.data;

        const [site] = await db
            .select({ siteId: sites.siteId })
            .from(sites)
            .where(eq(sites.siteId, siteId))
            .limit(1);

        if (!site) {
            return next(createHttpError(HttpCode.NOT_FOUND, "Site not found"));
        }

        const { niceId, contents } = await generateSiteBlueprintYaml(siteId);

        return response<ExportSiteBlueprintResponse>(res, {
            data: { name: niceId, contents },
            success: true,
            error: false,
            message: "Blueprint generated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                error instanceof Error ? error.message : "An error occurred"
            )
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, exitNodes, newts, Site } from "@server/db";
import { sites } from "@server/db";
import { eq, and, ne } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { SiteSchema } from "@server/routers/site/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import {
    enforcePaidFields,
    paidFeatureError,
    paidField
} from "@server/lib/billing/paidFields";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";
import { build } from "@server/build";
import { sendToClient } from "#dynamic/routers/ws";

const updateSiteParamsSchema = z.strictObject({
    siteId: z.coerce.number().int().positive()
});

const updateSiteBodySchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        niceId: z.string().min(1).max(255).optional(),
        dockerSocketEnabled: z.boolean().optional(),
        // kept off when the org isn't licensed for site auto-update
        autoUpdateEnabled: paidField(z.boolean().optional(), {
            feature: TierFeature.NewtAutoUpdate,
            label: "Site auto-update",
            off: [false, null],
            whenUnlicensed: false
        }),
        autoUpdateOverrideOrg: paidField(z.boolean().optional(), {
            feature: TierFeature.NewtAutoUpdate,
            label: "Site auto-update",
            off: [false, null],
            whenUnlicensed: false
        }),
        requireFixedExitNode: z.boolean().optional().openapi({
            description:
                "Only connect the site to exit nodes whose public IP address never changes. Pangolin Cloud only, on a paid plan."
        })
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    });

export type UpdateSiteResponse = z.infer<typeof SiteSchema>;

registry.registerPath({
    method: "post",
    path: "/site/{siteId}",
    description: "Update a site.",
    tags: [OpenAPITags.Site],
    request: {
        params: updateSiteParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateSiteBodySchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(SiteSchema)
});

export async function updateSite(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = updateSiteParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = updateSiteBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { siteId } = parsedParams.data;
        const updateData = parsedBody.data;

        const [existingSite] = await db
            .select()
            .from(sites)
            .where(eq(sites.siteId, siteId))
            .limit(1);

        if (!existingSite) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Site with ID ${siteId} not found`
                )
            );
        }

        // if niceId is provided, check if it's already in use by another site
        if (updateData.niceId) {
            const [existingSiteNiceIdOverlap] = await db
                .select()
                .from(sites)
                .where(
                    and(
                        eq(sites.niceId, updateData.niceId),
                        eq(sites.orgId, existingSite.orgId),
                        ne(sites.siteId, siteId)
                    )
                )
                .limit(1);

            if (existingSiteNiceIdOverlap) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        `A site with niceId "${updateData.niceId}" already exists`
                    )
                );
            }
        }

        // refuses turning on site auto-update when the org isn't licensed
        // for it (403 naming the feature), and keeps it off
        const paidError = await enforcePaidFields(
            existingSite.orgId,
            parsedBody.data as Record<string, unknown>,
            updateSiteBodySchema,
            existingSite
        );
        if (paidError) return next(paidError);

        if (updateData.requireFixedExitNode) {
            if (build !== "saas") {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "Fixed exit nodes are only available on Pangolin Cloud"
                    )
                );
            }
            const hasFixedExitNodesFeature = await isLicensedOrSubscribed(
                existingSite.orgId,
                tierMatrix[TierFeature.FixedExitNodes]
            );
            if (!hasFixedExitNodesFeature) {
                return next(paidFeatureError("Fixed exit nodes"));
            }
        }

        // // if remoteSubnets is provided, ensure it's a valid comma-separated list of cidrs
        // if (updateData.remoteSubnets) {
        //     const subnets = updateData.remoteSubnets
        //         .split(",")
        //         .map((s) => s.trim());
        //     for (const subnet of subnets) {
        //         if (!isValidCIDR(subnet)) {
        //             return next(
        //                 createHttpError(
        //                     HttpCode.BAD_REQUEST,
        //                     `Invalid CIDR format: ${subnet}`
        //                 )
        //             );
        //         }
        //     }
        // }

        const updatedSite = await db
            .update(sites)
            .set(updateData)
            .where(eq(sites.siteId, siteId))
            .returning();

        if (updatedSite.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Site with ID ${siteId} not found`
                )
            );
        }

        if (
            updateData.requireFixedExitNode &&
            !existingSite.requireFixedExitNode
        ) {
            await moveSiteToFixedExitNode(existingSite);
        }

        return response<UpdateSiteResponse>(res, {
            data: updatedSite[0],
            success: true,
            error: false,
            message: "Site updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

// A connected site on a node that is not fixed reconnects now instead of at
// its next restart. Newt asks for the exit node list again on reconnect, and
// that list only holds fixed nodes.
async function moveSiteToFixedExitNode(site: Site) {
    if (site.type !== "newt" || !site.exitNodeId) {
        return;
    }

    try {
        const [exitNode] = await db
            .select({ fixed: exitNodes.fixed, type: exitNodes.type })
            .from(exitNodes)
            .where(eq(exitNodes.exitNodeId, site.exitNodeId))
            .limit(1);

        if (exitNode && exitNode.type === "gerbil" && exitNode.fixed) {
            return;
        }

        const [newt] = await db
            .select({ newtId: newts.newtId })
            .from(newts)
            .where(eq(newts.siteId, site.siteId))
            .limit(1);

        if (!newt) {
            return;
        }

        logger.info(
            `Site ${site.siteId} now requires a fixed exit node. Asking newt ${newt.newtId} to reconnect.`
        );
        await sendToClient(newt.newtId, {
            type: "newt/wg/reconnect",
            data: {}
        });
    } catch (error) {
        logger.error(
            `Failed to move site ${site.siteId} to a fixed exit node: ${error}`
        );
    }
}

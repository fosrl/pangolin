import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db } from "@server/db";
import { clientSiteResources, clients, siteResources } from "@server/db";
import { and, eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { PrivateResourceIdParamsSchema } from "@server/routers/siteResource/types";
import { ClientSummarySchema } from "@server/routers/client/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";

const listSiteResourceClientsSchema = z
    .object({
        siteResourceId: z
            .string()
            .transform(Number)
            .pipe(z.number().int().positive())
    })
    .strict();

async function queryClients(siteResourceId: number) {
    return await db
        .select({
            clientId: clientSiteResources.clientId,
            name: clients.name,
            subnet: clients.subnet
        })
        .from(clientSiteResources)
        .innerJoin(clients, eq(clientSiteResources.clientId, clients.clientId))
        .innerJoin(
            siteResources,
            and(
                eq(
                    siteResources.siteResourceId,
                    clientSiteResources.siteResourceId
                ),
                eq(siteResources.orgId, clients.orgId)
            )
        )
        .where(eq(clientSiteResources.siteResourceId, siteResourceId));
}

export type ListSiteResourceClientsResponse = z.infer<
    typeof ListSiteResourceClientsResponseDataSchema
>;

const ListSiteResourceClientsResponseDataSchema = z.object({
    clients: z.array(ClientSummarySchema)
});

registry.registerPath({
    method: "get",
    path: "/site-resource/{siteResourceId}/clients",
    description: "List all clients for a site resource.",
    tags: [OpenAPITags.PrivateResourceLegacy],
    request: {
        params: listSiteResourceClientsSchema
    },
    responses: createApiSuccessResponses(
        ListSiteResourceClientsResponseDataSchema
    )
});

registry.registerPath({
    method: "get",
    path: "/private-resource/{resourceId}/clients",
    description: "List all clients for a site resource.",
    tags: [OpenAPITags.PrivateResource, OpenAPITags.Client],
    request: {
        params: PrivateResourceIdParamsSchema
    },
    responses: createApiSuccessResponses(
        ListSiteResourceClientsResponseDataSchema
    )
});

export async function listSiteResourceClients(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listSiteResourceClientsSchema.safeParse(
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

        const { siteResourceId } = parsedParams.data;

        const siteResourceClientsList = await queryClients(siteResourceId);

        return response<ListSiteResourceClientsResponse>(res, {
            data: {
                clients: siteResourceClientsList
            },
            success: true,
            error: false,
            message: "Site resource clients retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

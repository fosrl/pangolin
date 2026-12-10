/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { idp, idpOidcConfig, idpOrg, type Client } from "@server/db";
import {
    cleanUpDeletedUserClients,
    detachIdpUsers
} from "@server/lib/userDeletion";
import { and, count, eq, ne } from "drizzle-orm";
import { OpenAPITags, registry } from "@server/openApi";
import {
    createApiSuccessResponses,
    NullDataSchema
} from "@server/lib/openapi/createApiResponseSchema";

const paramsSchema = z
    .object({
        orgId: z.string().optional(), // Optional; used with org idp in saas
        idpId: z.coerce.number<number>()
    })
    .strict();

registry.registerPath({
    method: "delete",
    path: "/org/{orgId}/idp/{idpId}",
    description: "Delete IDP for a specific organization.",
    tags: [OpenAPITags.OrgIdp],
    request: {
        params: paramsSchema
    },
    responses: createApiSuccessResponses(NullDataSchema)
});

export async function deleteOrgIdp(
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

        const { orgId, idpId } = parsedParams.data;

        // Check if IDP exists
        const [existingIdp] = await db
            .select()
            .from(idp)
            .where(eq(idp.idpId, idpId));

        if (!existingIdp) {
            return next(createHttpError(HttpCode.NOT_FOUND, "IdP not found"));
        }

        // From an org, a shared IdP can only be deleted by the last org
        // using it. Other orgs have to unassociate it first. The root-key
        // /idp/:idpId route has no orgId and still deletes it everywhere.
        if (orgId) {
            const [{ otherOrgCount }] = await db
                .select({ otherOrgCount: count() })
                .from(idpOrg)
                .where(and(eq(idpOrg.idpId, idpId), ne(idpOrg.orgId, orgId)));

            if (otherOrgCount > 0) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        `This identity provider is shared with ${otherOrgCount} other organization(s). Unassociate it from all other organizations before deleting it.`
                    )
                );
            }
        }

        // Delete the IDP and its related records in a transaction. Deleting
        // it cascades to its users and their clients, so remove the users
        // from their orgs first (grants, billing usage) and clean up their
        // clients after commit.
        let deletedClients: Client[] = [];
        await db.transaction(async (trx) => {
            deletedClients = await detachIdpUsers(idpId, trx);

            // Delete OIDC config if it exists
            await trx
                .delete(idpOidcConfig)
                .where(eq(idpOidcConfig.idpId, idpId));

            // Delete IDP-org mappings
            await trx.delete(idpOrg).where(eq(idpOrg.idpId, idpId));

            // Delete the IDP itself
            await trx.delete(idp).where(eq(idp.idpId, idpId));
        });

        cleanUpDeletedUserClients(deletedClients);

        return response<null>(res, {
            data: null,
            success: true,
            error: false,
            message: "IdP deleted successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

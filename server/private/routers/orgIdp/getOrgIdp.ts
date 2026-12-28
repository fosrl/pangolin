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
import { db, idpOrg, loginPage, loginPageOrg, orgs } from "@server/db";
import { idp, idpOidcConfig } from "@server/db";
import { eq, and, ne } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import config from "@server/lib/config";
import { decrypt } from "@server/lib/crypto";
import { generateOidcRedirectUrl } from "@server/lib/idp/generateRedirectUrl";
import { GetOrgIdpResponse } from "@server/routers/orgIdp/types";
import { redactIDPAPIConfig } from "@app/lib/idpApiConfig";
import { decryptIDPAPIConfig } from "@server/private/lib/idpAPI/config";
import { GetOrgIdpResponseDataSchema } from "@server/routers/orgIdp/types";

const paramsSchema = z
    .object({
        orgId: z.string().nonempty(),
        idpId: z.coerce.number<number>()
    })
    .strict();

async function query(idpId: number, orgId: string) {
    const [res] = await db
        .select()
        .from(idp)
        .where(eq(idp.idpId, idpId))
        .leftJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId))
        .leftJoin(
            idpOrg,
            and(eq(idpOrg.idpId, idp.idpId), eq(idpOrg.orgId, orgId))
        )
        .limit(1);
    return res;
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/idp/{idpId}",
    description: "Get an IDP by its IDP ID for a specific organization.",
    tags: [OpenAPITags.OrgIdp],
    request: {
        params: paramsSchema
    },
    responses: createApiSuccessResponses(GetOrgIdpResponseDataSchema)
});

export async function getOrgIdp(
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

        const { idpId, orgId } = parsedParams.data;

        const idpRes = await query(idpId, orgId);

        if (!idpRes) {
            return next(createHttpError(HttpCode.NOT_FOUND, "Idp not found"));
        }

        const key = config.getRawConfig().server.secret!;

        if (idpRes.idp.type === "oidc") {
            const clientSecret = idpRes.idpOidcConfig!.clientSecret;
            const clientId = idpRes.idpOidcConfig!.clientId;

            idpRes.idpOidcConfig!.clientSecret = decrypt(clientSecret, key);
            idpRes.idpOidcConfig!.clientId = decrypt(clientId, key);
        }

        // The other orgs this IdP is shared with, so the dashboard can offer
        // unassociate (shared) or delete (last org).
        const sharedWithOrgs = await db
            .select({ orgId: orgs.orgId, orgName: orgs.name })
            .from(idpOrg)
            .innerJoin(orgs, eq(orgs.orgId, idpOrg.orgId))
            .where(and(eq(idpOrg.idpId, idpId), ne(idpOrg.orgId, orgId)))
            .orderBy(orgs.name);

        const redirectUrl = await generateOidcRedirectUrl(
            idpRes.idp.idpId,
            orgId
        );

        // never send the stored secrets (e.g. service account private key) back
        const redactedApiConfig = idpRes.idpOidcConfig
            ? redactIDPAPIConfig(
                  idpRes.idpOidcConfig.variant,
                  decryptIDPAPIConfig(idpRes.idp.apiConfig)
              )
            : null;

        return response<GetOrgIdpResponse>(res, {
            data: {
                ...idpRes,
                idp: {
                    ...idpRes.idp,
                    apiConfig: redactedApiConfig
                },
                redirectUrl,
                sharedWithOrgs
            },
            success: true,
            error: false,
            message: "Org Idp retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

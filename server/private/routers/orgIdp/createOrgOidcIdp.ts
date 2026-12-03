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
import { OpenAPITags, registry } from "@server/openApi";
import { idp, idpOidcConfig, idpOrg } from "@server/db";
import { generateOidcRedirectUrl } from "@server/lib/idp/generateRedirectUrl";
import { encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import { CreateOrgIdpResponse } from "@server/routers/orgIdp/types";
import { isSubscribed } from "#private/lib/isSubscribed";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { scopesForSessionRevalidation } from "@server/lib/idp/ensureOfflineAccessScope";
import { build } from "@server/build";
import { resolveIDPAPIConfig } from "@server/private/lib/idpAPI/config";
import {
    supportsApiIntegration,
    LEGACY_IDENTIFIER_SYNC_ERROR,
    syncBlockedByLegacyIdentifier
} from "@app/lib/idpApiConfig";
import { oidcClientDefaults } from "@server/lib/idp/oidcClientDefaults";

const paramsSchema = z.strictObject({ orgId: z.string().nonempty() });

const bodySchema = z.strictObject({
    name: z.string().nonempty(),
    // the OAuth client can be set later (on the IdP's OAuth tab); until then the
    // IdP can't be used to sign in
    clientId: z.string().optional().default(""),
    clientSecret: z.string().optional().default(""),
    authUrl: z.url().or(z.literal("")).optional(),
    tokenUrl: z.url().or(z.literal("")).optional(),
    identifierPath: z.string().nonempty().optional(),
    emailPath: z.string().optional(),
    namePath: z.string().optional(),
    scopes: z.string().nonempty().optional(),
    autoProvision: z.boolean().optional(),
    apiIntegrationEnabled: z.boolean().optional(),
    allowManualProvisioning: z.boolean().optional(),
    directorySyncEnabled: z.boolean().optional(),
    sessionRevalidation: z.boolean().optional(),
    variant: z.enum(["oidc", "google", "azure"]).optional().default("oidc"),
    roleMapping: z.string().optional(),
    orgMapping: z.string().nullish(),
    syncRoleMapping: z.string().nullish(),
    syncOrgMapping: z.string().nullish(),
    mappingsLinked: z.boolean().optional(),
    createMissingRoles: z.boolean().optional(),
    syncCreateMissingRoles: z.boolean().optional(),
    directorySyncDeletions: z.boolean().optional(),
    // provider-specific, validated against the variant's schema
    apiConfig: z.record(z.string(), z.unknown()).optional(),
    tags: z.string().optional()
});

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/idp/oidc",
    description: "Create an OIDC IdP for a specific organization.",
    tags: [OpenAPITags.OrgIdp],
    request: {
        params: paramsSchema,
        body: {
            content: {
                "application/json": {
                    schema: bodySchema
                }
            }
        }
    },
    responses: {
        200: {
            description: "Successful response",
            content: {
                "application/json": {
                    schema: z.object({
                        data: z.record(z.string(), z.any()).nullable(),
                        success: z.boolean(),
                        error: z.boolean(),
                        message: z.string(),
                        status: z.number()
                    })
                }
            }
        }
    }
});

export async function createOrgOidcIdp(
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

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const {
            clientId,
            clientSecret,
            name,
            variant,
            roleMapping,
            orgMapping: orgMappingBody,
            apiIntegrationEnabled,
            allowManualProvisioning,
            directorySyncEnabled,
            syncRoleMapping,
            syncOrgMapping,
            mappingsLinked,
            createMissingRoles,
            syncCreateMissingRoles,
            directorySyncDeletions,
            apiConfig,
            tags
        } = parsedBody.data;

        let { autoProvision, sessionRevalidation = false } = parsedBody.data;

        // unset fields get the variant's defaults (see oidcClientDefaults)
        const defaults = oidcClientDefaults(variant);
        const authUrl = parsedBody.data.authUrl || defaults.authUrl;
        const tokenUrl = parsedBody.data.tokenUrl || defaults.tokenUrl;
        const identifierPath =
            parsedBody.data.identifierPath ?? defaults.identifierPath;
        const emailPath = parsedBody.data.emailPath ?? defaults.emailPath;
        const namePath = parsedBody.data.namePath ?? defaults.namePath;
        let scopes = parsedBody.data.scopes ?? defaults.scopes;

        if (build == "saas") {
            // this is not paywalled with a ee license because this whole endpoint is restricted
            const subscribed = await isSubscribed(
                orgId,
                tierMatrix.deviceApprovals
            );
            if (!subscribed) {
                autoProvision = false;
            }

            const sessionRevalidationSubscribed = await isSubscribed(
                orgId,
                tierMatrix.sessionRevalidation
            );
            if (!sessionRevalidationSubscribed) {
                sessionRevalidation = false;
            }
        }

        if (sessionRevalidation) {
            scopes = scopesForSessionRevalidation(scopes, variant);
        }

        // the API integration (and sync, which needs it) is only supported for google/azure idps
        const apiIntegrationSupported = supportsApiIntegration(variant);
        const effectiveApiIntegrationEnabled =
            apiIntegrationSupported && !!apiIntegrationEnabled;
        const effectiveDirectorySyncEnabled =
            apiIntegrationSupported && !!directorySyncEnabled;

        if (
            syncBlockedByLegacyIdentifier({
                variant,
                syncEnabled: effectiveDirectorySyncEnabled,
                identifierPath
            })
        ) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    LEGACY_IDENTIFIER_SYNC_ERROR
                )
            );
        }

        if (effectiveDirectorySyncEnabled && !effectiveApiIntegrationEnabled) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Directory sync requires the API integration"
                )
            );
        }

        // the API integration and sync are paid features
        const enablesApiFeatures =
            effectiveApiIntegrationEnabled || effectiveDirectorySyncEnabled;
        if (
            enablesApiFeatures &&
            !(await isLicensedOrSubscribed(orgId, tierMatrix.idpAPIIntegration))
        ) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "The IdP API integration and directory sync are not available on your current plan"
                )
            );
        }

        const resolvedApiConfig = resolveIDPAPIConfig({
            variant,
            incomingApiConfig: apiConfig,
            existingEncryptedApiConfig: null,
            apiIntegrationEnabled: effectiveApiIntegrationEnabled
        });
        if (!resolvedApiConfig.success) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, resolvedApiConfig.error)
            );
        }

        const key = config.getRawConfig().server.secret!;

        const encryptedSecret = encrypt(clientSecret, key);
        const encryptedClientId = encrypt(clientId, key);

        let idpId: number | undefined;
        await db.transaction(async (trx) => {
            const [idpRes] = await trx
                .insert(idp)
                .values({
                    name,
                    autoProvision: false,
                    sessionRevalidation,
                    apiIntegrationEnabled: effectiveApiIntegrationEnabled,
                    allowManualProvisioning,
                    directorySyncEnabled: effectiveDirectorySyncEnabled,
                    apiConfig: resolvedApiConfig.value,
                    type: "oidc",
                    tags
                })
                .returning();

            idpId = idpRes.idpId;

            await trx.insert(idpOidcConfig).values({
                idpId: idpRes.idpId,
                clientId: encryptedClientId,
                clientSecret: encryptedSecret,
                authUrl,
                tokenUrl,
                scopes,
                identifierPath,
                emailPath,
                namePath,
                variant
            });

            await trx.insert(idpOrg).values({
                idpId: idpRes.idpId,
                orgId: orgId,
                roleMapping: roleMapping || null,
                orgMapping: orgMappingBody,
                autoProvision: autoProvision ?? false,
                syncRoleMapping: syncRoleMapping || null,
                syncOrgMapping: syncOrgMapping || null,
                mappingsLinked: mappingsLinked ?? true,
                createMissingRoles: createMissingRoles ?? false,
                syncCreateMissingRoles: syncCreateMissingRoles ?? false,
                directorySyncDeletions: directorySyncDeletions ?? true
            });
        });

        const redirectUrl = await generateOidcRedirectUrl(
            idpId as number,
            orgId
        );

        return response<CreateOrgIdpResponse>(res, {
            data: {
                idpId: idpId as number,
                redirectUrl
            },
            success: true,
            error: false,
            message: "Org Idp created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

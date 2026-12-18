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
import { deleteLoginClaimsForIdp } from "@server/lib/idp/loginClaims";
import { createApiResponseSchema } from "@server/lib/openapi/createApiResponseSchema";
import { db, idpOrg } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { idp, idpOidcConfig } from "@server/db";
import { eq, and } from "drizzle-orm";
import { encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import { isSubscribed } from "#private/lib/isSubscribed";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { scopesForSessionRevalidation } from "@server/lib/idp/ensureOfflineAccessScope";
import { clearIdpSessionGrants } from "#private/auth/sessions/idpRevalidation";
import { build } from "@server/build";
import { rpLogoutSettingsError } from "@server/lib/idp/endSessionUrl";
import { deleteSessionIdTokensForIdp } from "@server/lib/idp/rpLogout";
import { resolveIDPAPIConfig } from "@server/private/lib/idpAPI/config";
import {
    supportsApiIntegration,
    LEGACY_IDENTIFIER_SYNC_ERROR,
    syncBlockedByLegacyIdentifier
} from "@app/lib/idpApiConfig";

const paramsSchema = z
    .object({
        orgId: z.string().nonempty(),
        idpId: z.coerce.number<number>()
    })
    .strict();

const bodySchema = z.strictObject({
    name: z.string().optional(),
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    authUrl: z.string().optional(),
    tokenUrl: z.string().optional(),
    identifierPath: z.string().optional(),
    emailPath: z.string().optional(),
    namePath: z.string().optional(),
    scopes: z.string().optional(),
    // RP-initiated logout; "" clears the end session URL
    rpLogoutEnabled: z.boolean().optional(),
    endSessionUrl: z.union([z.url(), z.literal("")]).nullish(),
    autoProvision: z.boolean().optional(),
    apiIntegrationEnabled: z.boolean().optional(),
    allowManualProvisioning: z.boolean().optional(),
    directorySyncEnabled: z.boolean().optional(),
    sessionRevalidation: z.boolean().optional(),
    // keep each user's claims from their last login, for admins to debug mappings
    storeLoginClaims: z.boolean().optional(),
    roleMapping: z.string().optional(),
    orgMapping: z.string().nullish(),
    syncRoleMapping: z.string().nullish(),
    syncOrgMapping: z.string().nullish(),
    mappingsLinked: z.boolean().optional(),
    createMissingRoles: z.boolean().optional(),
    syncCreateMissingRoles: z.boolean().optional(),
    directorySyncDeletions: z.boolean().optional(),
    // provider-specific, omitted secrets are kept from the stored config
    apiConfig: z.record(z.string(), z.unknown()).optional(),
    tags: z.string().optional()
});

export type UpdateOrgIdpResponse = z.infer<
    typeof UpdateOrgIdpResponseDataSchema
>;
const UpdateOrgIdpResponseDataSchema = z.object({
    idpId: z.number()
});

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/idp/{idpId}/oidc",
    description: "Update an OIDC IdP for a specific organization.",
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
                    schema: createApiResponseSchema(
                        UpdateOrgIdpResponseDataSchema
                    )
                }
            }
        }
    }
});

export async function updateOrgOidcIdp(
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

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { idpId, orgId } = parsedParams.data;
        const {
            clientId,
            clientSecret,
            authUrl,
            tokenUrl,
            identifierPath,
            emailPath,
            namePath,
            name,
            roleMapping,
            orgMapping,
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
            storeLoginClaims,
            tags,
            rpLogoutEnabled
        } = parsedBody.data;
        // "" clears it
        const endSessionUrl =
            parsedBody.data.endSessionUrl === ""
                ? null
                : parsedBody.data.endSessionUrl;

        let { autoProvision, scopes, sessionRevalidation } = parsedBody.data;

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

        if (sessionRevalidation === true) {
            const [existingConfig] = await db
                .select({
                    scopes: idpOidcConfig.scopes,
                    variant: idpOidcConfig.variant
                })
                .from(idpOidcConfig)
                .where(eq(idpOidcConfig.idpId, idpId))
                .limit(1);
            const baseScopes = scopes ?? existingConfig?.scopes;
            if (baseScopes) {
                scopes = scopesForSessionRevalidation(
                    baseScopes,
                    existingConfig?.variant
                );
            }
        }

        // Check if IDP exists and is of type OIDC
        const [existingIdp] = await db
            .select()
            .from(idp)
            .where(eq(idp.idpId, idpId));

        if (!existingIdp) {
            return next(createHttpError(HttpCode.NOT_FOUND, "IdP not found"));
        }

        const [existingIdpOrg] = await db
            .select()
            .from(idpOrg)
            .where(and(eq(idpOrg.orgId, orgId), eq(idpOrg.idpId, idpId)));

        if (!existingIdpOrg) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "IdP not found for this organization"
                )
            );
        }

        if (existingIdp.type !== "oidc") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "IdP is not an OIDC provider"
                )
            );
        }

        const key = config.getRawConfig().server.secret!;
        const encryptedSecret = clientSecret
            ? encrypt(clientSecret, key)
            : undefined;
        const encryptedClientId = clientId ? encrypt(clientId, key) : undefined;

        const [existingOidcConfig] = await db
            .select({
                variant: idpOidcConfig.variant,
                identifierPath: idpOidcConfig.identifierPath,
                authUrl: idpOidcConfig.authUrl,
                rpLogoutEnabled: idpOidcConfig.rpLogoutEnabled,
                endSessionUrl: idpOidcConfig.endSessionUrl
            })
            .from(idpOidcConfig)
            .where(eq(idpOidcConfig.idpId, idpId));

        const rpLogoutError = rpLogoutSettingsError({
            variant: existingOidcConfig?.variant ?? "oidc",
            authUrl: authUrl ?? existingOidcConfig?.authUrl ?? "",
            endSessionUrl:
                endSessionUrl === undefined
                    ? (existingOidcConfig?.endSessionUrl ?? null)
                    : endSessionUrl,
            rpLogoutEnabled:
                rpLogoutEnabled ?? existingOidcConfig?.rpLogoutEnabled ?? false
        });
        if (rpLogoutError) {
            return next(createHttpError(HttpCode.BAD_REQUEST, rpLogoutError));
        }

        // the API integration (and sync, which needs it) is only supported for google/azure idps
        const apiIntegrationSupported = supportsApiIntegration(
            existingOidcConfig?.variant
        );
        // omitted flags keep their stored value
        const effectiveApiIntegrationEnabled =
            apiIntegrationSupported &&
            (apiIntegrationEnabled ?? existingIdp.apiIntegrationEnabled);
        const effectiveDirectorySyncEnabled =
            apiIntegrationSupported &&
            (directorySyncEnabled ?? existingIdp.directorySyncEnabled);

        if (
            syncBlockedByLegacyIdentifier({
                variant: existingOidcConfig?.variant,
                syncEnabled: effectiveDirectorySyncEnabled,
                identifierPath:
                    identifierPath || existingOidcConfig?.identifierPath,
                before: {
                    syncEnabled: existingIdp.directorySyncEnabled,
                    identifierPath: existingOidcConfig?.identifierPath
                }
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

        // the API integration and sync are paid features. Only turning them on is refused:
        // after a downgrade the stored settings stay and other edits must still save
        const enablesApiFeatures =
            (effectiveApiIntegrationEnabled &&
                !existingIdp.apiIntegrationEnabled) ||
            (effectiveDirectorySyncEnabled &&
                !existingIdp.directorySyncEnabled);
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
            variant: existingOidcConfig?.variant ?? "oidc",
            incomingApiConfig: apiConfig,
            existingEncryptedApiConfig: existingIdp.apiConfig,
            apiIntegrationEnabled: effectiveApiIntegrationEnabled
        });
        if (!resolvedApiConfig.success) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, resolvedApiConfig.error)
            );
        }

        await db.transaction(async (trx) => {
            const idpData = {
                name,
                sessionRevalidation,
                storeLoginClaims,
                apiIntegrationEnabled: effectiveApiIntegrationEnabled,
                allowManualProvisioning,
                directorySyncEnabled: effectiveDirectorySyncEnabled,
                apiConfig: resolvedApiConfig.value,
                tags
            };

            // only update if at least one key is not undefined
            let keysToUpdate = Object.keys(idpData).filter(
                (key) => idpData[key as keyof typeof idpData] !== undefined
            );

            if (keysToUpdate.length > 0) {
                await trx.update(idp).set(idpData).where(eq(idp.idpId, idpId));
            }

            const configData = {
                clientId: encryptedClientId,
                clientSecret: encryptedSecret,
                authUrl,
                tokenUrl,
                scopes,
                identifierPath,
                emailPath,
                namePath,
                rpLogoutEnabled,
                endSessionUrl
            };

            keysToUpdate = Object.keys(configData).filter(
                (key) =>
                    configData[key as keyof typeof configData] !== undefined
            );

            if (keysToUpdate.length > 0) {
                // Update OIDC config
                await trx
                    .update(idpOidcConfig)
                    .set(configData)
                    .where(eq(idpOidcConfig.idpId, idpId));
            }

            const idpOrgPolicyPatch: {
                roleMapping?: string;
                orgMapping?: string | null;
                syncRoleMapping?: string | null;
                syncOrgMapping?: string | null;
                mappingsLinked?: boolean;
                createMissingRoles?: boolean;
                syncCreateMissingRoles?: boolean;
                directorySyncDeletions?: boolean;
                autoProvision?: boolean;
            } = {};
            if (roleMapping !== undefined) {
                idpOrgPolicyPatch.roleMapping = roleMapping;
            }
            if (orgMapping !== undefined) {
                idpOrgPolicyPatch.orgMapping = orgMapping;
            }
            if (syncRoleMapping !== undefined) {
                idpOrgPolicyPatch.syncRoleMapping = syncRoleMapping;
            }
            if (syncOrgMapping !== undefined) {
                idpOrgPolicyPatch.syncOrgMapping = syncOrgMapping;
            }
            if (mappingsLinked !== undefined) {
                idpOrgPolicyPatch.mappingsLinked = mappingsLinked;
            }
            if (createMissingRoles !== undefined) {
                idpOrgPolicyPatch.createMissingRoles = createMissingRoles;
            }
            if (syncCreateMissingRoles !== undefined) {
                idpOrgPolicyPatch.syncCreateMissingRoles =
                    syncCreateMissingRoles;
            }
            if (directorySyncDeletions !== undefined) {
                idpOrgPolicyPatch.directorySyncDeletions =
                    directorySyncDeletions;
            }
            if (autoProvision !== undefined) {
                idpOrgPolicyPatch.autoProvision = autoProvision;
            }
            if (Object.keys(idpOrgPolicyPatch).length > 0) {
                await trx
                    .update(idpOrg)
                    .set(idpOrgPolicyPatch)
                    .where(
                        and(eq(idpOrg.idpId, idpId), eq(idpOrg.orgId, orgId))
                    );
            }
        });

        if (sessionRevalidation === false) {
            await clearIdpSessionGrants(idpId);
        }

        // turning it off forgets the ID tokens stored for it
        if (rpLogoutEnabled === false) {
            await deleteSessionIdTokensForIdp(idpId);
        }

        // turning it off forgets the claims stored so far
        if (storeLoginClaims === false) {
            await deleteLoginClaimsForIdp(idpId);
        }

        return response<UpdateOrgIdpResponse>(res, {
            data: {
                idpId
            },
            success: true,
            error: false,
            message: "Org IdP updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

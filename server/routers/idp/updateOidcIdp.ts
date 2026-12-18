import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { deleteLoginClaimsForIdp } from "@server/lib/idp/loginClaims";
import { createApiResponseSchema } from "@server/lib/openapi/createApiResponseSchema";
import { db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { idp, idpOidcConfig } from "@server/db";
import { eq } from "drizzle-orm";
import { encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import { resolveIDPAPIConfig } from "#dynamic/lib/idpAPI/config";
import license from "#dynamic/license/license";
import {
    supportsApiIntegration,
    LEGACY_IDENTIFIER_SYNC_ERROR,
    syncBlockedByLegacyIdentifier
} from "@app/lib/idpApiConfig";
import { scopesForSessionRevalidation } from "@server/lib/idp/ensureOfflineAccessScope";
import { clearIdpSessionGrants } from "#dynamic/auth/sessions/idpRevalidation";
import { rpLogoutSettingsError } from "@server/lib/idp/endSessionUrl";
import { deleteSessionIdTokensForIdp } from "@server/lib/idp/rpLogout";

const paramsSchema = z
    .object({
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
    directorySyncDeletions: z.boolean().optional(),
    // provider-specific, omitted secrets are kept from the stored config
    apiConfig: z.record(z.string(), z.unknown()).optional(),
    sessionRevalidation: z.boolean().optional(),
    storeLoginClaims: z.boolean().optional(),
    defaultRoleMapping: z.string().optional(),
    defaultOrgMapping: z.string().optional(),
    defaultCreateMissingRoles: z.boolean().optional(),
    defaultSyncRoleMapping: z.string().nullish(),
    defaultSyncOrgMapping: z.string().nullish(),
    defaultSyncCreateMissingRoles: z.boolean().optional(),
    defaultMappingsLinked: z.boolean().optional(),
    tags: z.string().optional(),
    variant: z.enum(["oidc", "google", "azure", "okta", "jumpcloud"]).optional()
});

export type UpdateIdpResponse = z.infer<typeof UpdateIdpResponseDataSchema>;
const UpdateIdpResponseDataSchema = z.object({
    idpId: z.number()
});

registry.registerPath({
    method: "post",
    path: "/idp/{idpId}/oidc",
    description: "Update an OIDC IdP.",
    tags: [OpenAPITags.GlobalIdp],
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
                    schema: createApiResponseSchema(UpdateIdpResponseDataSchema)
                }
            }
        }
    }
});

export async function updateOidcIdp(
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

        const { idpId } = parsedParams.data;
        const {
            clientId,
            clientSecret,
            authUrl,
            tokenUrl,
            identifierPath,
            emailPath,
            namePath,
            name,
            autoProvision,
            apiIntegrationEnabled,
            allowManualProvisioning,
            directorySyncEnabled,
            directorySyncDeletions,
            apiConfig,
            storeLoginClaims,
            defaultRoleMapping,
            defaultOrgMapping,
            defaultCreateMissingRoles,
            defaultSyncRoleMapping,
            defaultSyncOrgMapping,
            defaultSyncCreateMissingRoles,
            defaultMappingsLinked,
            tags,
            variant,
            rpLogoutEnabled
        } = parsedBody.data;
        // "" clears it
        const endSessionUrl =
            parsedBody.data.endSessionUrl === ""
                ? null
                : parsedBody.data.endSessionUrl;

        let { scopes, sessionRevalidation } = parsedBody.data;

        if (process.env.IDENTITY_PROVIDER_MODE === "org") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Global IdP creation is not allowed in the current identity provider mode. Set app.identity_provider_mode to 'global' in the private configuration to enable this feature."
                )
            );
        }

        // Check if IDP exists and is of type OIDC
        const [existingIdp] = await db
            .select()
            .from(idp)
            .where(eq(idp.idpId, idpId));

        if (!existingIdp) {
            return next(createHttpError(HttpCode.NOT_FOUND, "IdP not found"));
        }

        if (existingIdp.type !== "oidc") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "IdP is not an OIDC provider"
                )
            );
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
            const effectiveVariant = variant ?? existingConfig?.variant;
            const baseScopes = scopes ?? existingConfig?.scopes;
            if (baseScopes) {
                scopes = scopesForSessionRevalidation(
                    baseScopes,
                    effectiveVariant
                );
            }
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
        const effectiveVariant =
            variant ?? existingOidcConfig?.variant ?? "oidc";

        const rpLogoutError = rpLogoutSettingsError({
            variant: effectiveVariant,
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
        const apiIntegrationSupported =
            supportsApiIntegration(effectiveVariant);
        // omitted flags keep their stored value
        const effectiveApiIntegrationEnabled =
            apiIntegrationSupported &&
            (apiIntegrationEnabled ?? existingIdp.apiIntegrationEnabled);
        const effectiveDirectorySyncEnabled =
            apiIntegrationSupported &&
            (directorySyncEnabled ?? existingIdp.directorySyncEnabled);

        if (
            syncBlockedByLegacyIdentifier({
                variant: effectiveVariant,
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

        // the API integration and sync need a license (always unlocked on saas, never on oss).
        // Only turning them on is refused, so other edits still save without a license
        const enablesApiFeatures =
            (effectiveApiIntegrationEnabled &&
                !existingIdp.apiIntegrationEnabled) ||
            (effectiveDirectorySyncEnabled &&
                !existingIdp.directorySyncEnabled);
        if (enablesApiFeatures && !(await license.isUnlocked())) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "The IdP API integration and directory sync require a valid license"
                )
            );
        }

        const resolvedApiConfig = resolveIDPAPIConfig({
            variant: effectiveVariant,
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
                autoProvision,
                apiIntegrationEnabled: effectiveApiIntegrationEnabled,
                allowManualProvisioning,
                directorySyncEnabled: effectiveDirectorySyncEnabled,
                directorySyncDeletions,
                apiConfig: resolvedApiConfig.value,
                sessionRevalidation,
                storeLoginClaims,
                defaultRoleMapping,
                defaultOrgMapping,
                defaultCreateMissingRoles,
                defaultSyncRoleMapping,
                defaultSyncOrgMapping,
                defaultSyncCreateMissingRoles,
                defaultMappingsLinked,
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
                variant,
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

        return response<UpdateIdpResponse>(res, {
            data: {
                idpId
            },
            success: true,
            error: false,
            message: "IdP updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

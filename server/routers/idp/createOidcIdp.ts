import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { createApiResponseSchema } from "@server/lib/openapi/createApiResponseSchema";
import { db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { idp, idpOidcConfig, idpOrg, orgs } from "@server/db";
import { generateOidcRedirectUrl } from "@server/lib/idp/generateRedirectUrl";
import { scopesForSessionRevalidation } from "@server/lib/idp/ensureOfflineAccessScope";
import { encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import { resolveIDPAPIConfig } from "#dynamic/lib/idpAPI/config";
import license from "#dynamic/license/license";
import {
    supportsApiIntegration,
    LEGACY_IDENTIFIER_SYNC_ERROR,
    syncBlockedByLegacyIdentifier
} from "@app/lib/idpApiConfig";
import { oidcClientDefaults } from "@server/lib/idp/oidcClientDefaults";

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
    directorySyncDeletions: z.boolean().optional(),
    // provider-specific, validated against the variant's schema
    apiConfig: z.record(z.string(), z.unknown()).optional(),
    sessionRevalidation: z.boolean().optional(),
    tags: z.string().optional(),
    variant: z
        .enum(["oidc", "google", "azure", "okta", "jumpcloud"])
        .optional()
        .default("oidc")
});

export type CreateIdpResponse = z.infer<typeof CreateIdpResponseDataSchema>;
const CreateIdpResponseDataSchema = z.object({
    idpId: z.number(),
    redirectUrl: z.string()
});

registry.registerPath({
    method: "put",
    path: "/idp/oidc",
    description: "Create an OIDC IdP.",
    tags: [OpenAPITags.GlobalIdp],
    request: {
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
                    schema: createApiResponseSchema(CreateIdpResponseDataSchema)
                }
            }
        }
    }
});

export async function createOidcIdp(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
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
            autoProvision,
            apiIntegrationEnabled,
            allowManualProvisioning,
            directorySyncEnabled,
            directorySyncDeletions,
            apiConfig,
            tags,
            variant
        } = parsedBody.data;

        let { sessionRevalidation = false } = parsedBody.data;

        // unset fields get the variant's defaults (see oidcClientDefaults)
        const defaults = oidcClientDefaults(variant);
        const authUrl = parsedBody.data.authUrl || defaults.authUrl;
        const tokenUrl = parsedBody.data.tokenUrl || defaults.tokenUrl;
        const identifierPath =
            parsedBody.data.identifierPath ?? defaults.identifierPath;
        const emailPath = parsedBody.data.emailPath ?? defaults.emailPath;
        const namePath = parsedBody.data.namePath ?? defaults.namePath;
        let scopes = parsedBody.data.scopes ?? defaults.scopes;

        if (process.env.IDENTITY_PROVIDER_MODE === "org") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Global IdP creation is not allowed in the current identity provider mode. Set app.identity_provider_mode to 'global' in the private configuration to enable this feature."
                )
            );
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

        // the API integration and sync need a license (always unlocked on saas, never on oss).
        // Global IdPs aren't tied to one org, the sync job checks each org's plan
        const enablesApiFeatures =
            effectiveApiIntegrationEnabled || effectiveDirectorySyncEnabled;
        if (enablesApiFeatures && !(await license.isUnlocked())) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "The IdP API integration and directory sync require a valid license"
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

        if (sessionRevalidation) {
            scopes = scopesForSessionRevalidation(scopes, variant);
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
                    autoProvision,
                    apiIntegrationEnabled: effectiveApiIntegrationEnabled,
                    allowManualProvisioning,
                    directorySyncEnabled: effectiveDirectorySyncEnabled,
                    directorySyncDeletions,
                    apiConfig: resolvedApiConfig.value,
                    sessionRevalidation,
                    type: "oidc",
                    tags,
                    defaultOrgMapping: `'{{orgId}}'`,
                    defaultRoleMapping: `'Member'`,
                    defaultSyncOrgMapping: `'{{orgId}}'`,
                    defaultSyncRoleMapping: `'Member'`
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
        });

        const redirectUrl = await generateOidcRedirectUrl(idpId as number);

        return response<CreateIdpResponse>(res, {
            data: {
                idpId: idpId as number,
                redirectUrl
            },
            success: true,
            error: false,
            message: "Idp created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

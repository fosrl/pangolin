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
import { b64url } from "@app/lib/b64url";
import {
    oktaIDPAPIConfigSchema,
    type OktaIDPAPIConfig
} from "@app/lib/idpApiConfig";
import logger from "@server/logger";
import { createSign } from "crypto";
import z from "zod";
import { fromError } from "zod-validation-error";
import { decryptIDPAPIConfig } from "./config";
import { runApiIntegrationTest } from "./testConnection";
import {
    IDPAPIProvider,
    type IDPAPIProviderIdp,
    type IdpApiTestResult,
    type IDPDirectoryFetchResult,
    type IDPDirectoryUser,
    type IDPGroup
} from "./types";

const tokenBodySchema = z.object({
    expires_in: z.int(),
    access_token: z.string()
});

export class OktaDirectorySyncProvider extends IDPAPIProvider {
    async fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        // TODO...
        return {
            users: []
        };
    }
    externalIdFromClaims(claims: Record<string, unknown>): string | null {
        // TODO...
        return null;
    }

    async fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        // TODO...
        return [];
    }
    toClaims(user: IDPDirectoryUser): object {
        // TODO...
        return {};
    }

    #getAPIConfig(idpRes: IDPAPIProviderIdp): OktaIDPAPIConfig {
        try {
            return oktaIDPAPIConfigSchema.parse(
                decryptIDPAPIConfig(idpRes.idp.apiConfig)
            );
        } catch (e) {
            throw new Error(
                `Directory sync: invalid directory sync config for Okta IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }

    testConnection(): Promise<IdpApiTestResult> {
        // TODO...
        return runApiIntegrationTest({
            getToken: () =>
                this.#getToken(this.idp, this.#getAPIConfig(this.idp)),
            readUsers: async (token) => {
                throw new Error("Not implemented yet");
            },
            readGroups: async (token) => {
                throw new Error("Not implemented yet");
            },
            readUserGroups: async (token, userId) => {
                throw new Error("Not implemented yet");
            }
        });
    }

    /**
     * Gets a new access token on every call. Not cached: a per-node cache would
     * keep serving an old one after the IdP's credentials change.
     */
    async #getToken(
        idpRes: IDPAPIProviderIdp,
        apiConfig: OktaIDPAPIConfig
    ): Promise<string> {
        logger.debug(`Fetching access token for okta IdP ${idpRes.idp.idpId}`);
        const now = Math.floor(Date.now() / 1000);

        const headerJson = {
            alg: "RS256",
            typ: "JWT",
            keyid: apiConfig.keyId ?? undefined
        };
        const claimsJson = {
            iss: apiConfig.clientId,
            sub: apiConfig.clientId,
            aud: idpRes.idpOidcConfig.tokenUrl,
            iat: now,
            exp: now + 300 // max 5min
        };

        const header = b64url(JSON.stringify(headerJson));
        const claims = b64url(JSON.stringify(claimsJson));

        const signature = createSign("RSA-SHA256")
            .update(`${header}.${claims}`)
            .sign(apiConfig.privateKey, "base64url");

        const bodyJson = {
            grant_type: "client_credentials",
            scope: "okta.users.read okta.groups.read",
            client_assertion_type:
                "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
            client_assertion: `${header}.${claims}.${signature}`
        };

        console.dir(
            {
                headerJson,
                claimsJson,
                signature,
                "idpRes.idpOidcConfig.tokenUrl": idpRes.idpOidcConfig.tokenUrl,
                bodyJson
            },
            { depth: null }
        );

        const res = await fetch(idpRes.idpOidcConfig.tokenUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json"
            },
            body: new URLSearchParams(bodyJson)
        });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) {
            let reason =
                body.error_description ??
                body.error ??
                res.statusText ??
                "no error details in response";

            throw new Error(
                `Directory sync: Okta token request for IdP ${idpRes.idp.idpId} failed (HTTP ${res.status}): ${reason}`
            );
        }

        try {
            const tokenResponse = tokenBodySchema.parse(body);

            logger.debug(
                `Got access token (expires in: ${tokenResponse.expires_in}s)`
            );

            return tokenResponse.access_token;
        } catch (e) {
            throw new Error(
                `Directory sync: unexpected Google Workspace token response for IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }
}

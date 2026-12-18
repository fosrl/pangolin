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

import {
    jumpcloudIDPAPIConfigSchema,
    type JumpcloudIDPAPIConfig
} from "@app/lib/idpApiConfig";
import {
    IDPAPIProvider,
    type IDPAPIProviderIdp,
    type IdpApiTestResult,
    type IDPDirectoryFetchResult,
    type IDPDirectoryUser,
    type IDPGroup
} from "./types";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import z from "zod";
import { runApiIntegrationTest } from "./testConnection";
import { decryptIDPAPIConfig } from "./config";

const tokenBodySchema = z.object({
    expires_in: z.int(),
    access_token: z.string()
});

export class JumpcloudDirectorySyncProvider extends IDPAPIProvider {
    toClaims(user: IDPDirectoryUser): object {
        const url = new URL(this.idp.idpOidcConfig.authUrl);
        return {
            sub: user.externalId,
            iss: `${url.protocol}//${url.hostname}/`,
            email: user.email,
            email_verified: true,
            name: user.name,
            preferred_username: user.username,
            groups: user.groups.map((g) => g.id),
            groupNames: user.groups.map((g) => g.displayName)
        };
    }

    externalIdFromClaims(claims: Record<string, unknown>): string | null {
        // the token `sub` is the Directory user `id`
        return claims.sub?.toString() ?? null;
    }

    #getAPIConfig(idpRes: IDPAPIProviderIdp): JumpcloudIDPAPIConfig {
        try {
            return jumpcloudIDPAPIConfigSchema.parse(
                decryptIDPAPIConfig(idpRes.idp.apiConfig)
            );
        } catch (e) {
            throw new Error(
                `Directory sync: invalid directory sync config for Okta IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }

    /**
     * Gets a new access token on every call. Not cached: a per-node cache would
     * keep serving an old one after the IdP's credentials change.
     */
    async #getToken(
        idpRes: IDPAPIProviderIdp,
        apiConfig: JumpcloudIDPAPIConfig
    ): Promise<string> {
        logger.debug(
            `Fetching access token for Jumpcloud IdP ${idpRes.idp.idpId}`
        );
        const key = btoa(`${apiConfig.clientId}:${apiConfig.clientSecret}`);

        // the token URL for the service account with `admin-<token-url>`
        const tokenUrl = new URL(idpRes.idpOidcConfig.tokenUrl);
        tokenUrl.hostname = "admin-" + tokenUrl.hostname;

        const res = await fetch(tokenUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Authorization: `Basic ${key}`,
                Accept: "application/json"
            },
            body: new URLSearchParams({
                grant_type: "client_credentials",
                scope: "api"
            })
        });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) {
            let reason =
                body.error_description ??
                body.error ??
                res.statusText ??
                "no error details in response";

            throw new Error(
                `Directory sync: Jumpcloud token request for IdP ${idpRes.idp.idpId} failed (HTTP ${res.status}): ${reason}`
            );
        }

        try {
            console.dir({ body }, { depth: null });
            const tokenResponse = tokenBodySchema.parse(body);

            logger.debug(
                `Got access token (expires in: ${tokenResponse.expires_in}s)`
            );

            return tokenResponse.access_token;
        } catch (e) {
            throw new Error(
                `Directory sync: unexpected Jumpcloud token response for IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }

    fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        throw new Error("Method not implemented.");
    }
    fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        throw new Error("Method not implemented.");
    }
    findDirectoryUserByEmail(email: string): Promise<IDPDirectoryUser | null> {
        throw new Error("Method not implemented.");
    }
    testConnection(): Promise<IdpApiTestResult> {
        return runApiIntegrationTest({
            getToken: () =>
                this.#getToken(this.idp, this.#getAPIConfig(this.idp)),
            readGroups(token) {
                throw new Error("Not implemented");
            },
            readUserGroups(token, userId) {
                throw new Error("Not implemented");
            },
            readUsers(token) {
                throw new Error("Not implemented");
            }
        });
    }
}

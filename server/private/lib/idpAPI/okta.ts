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
import { readOrThrow, runApiIntegrationTest } from "./testConnection";
import {
    IDPAPIProvider,
    type IDPAPIProviderIdp,
    type IdpApiTestResult,
    type IDPDirectoryFetchResult,
    type IDPDirectoryUser,
    type IDPGroup
} from "./types";
import type { now } from "moment";

const tokenBodySchema = z.object({
    expires_in: z.int(),
    access_token: z.string()
});

const userBodySchema = z.array(
    z.object({
        id: z.string(),
        status: z.enum([
            "ACTIVE",
            "DEPROVISIONED",
            "LOCKED_OUT",
            "PASSWORD_EXPIRED",
            "PROVISIONED",
            "RECOVERY",
            "STAGED",
            "SUSPENDED"
        ]),
        profile: z.object({
            firstName: z.string().nullable(),
            lastName: z.string().nullable(),
            secondEmail: z.email().nullable(),
            login: z.string(),
            email: z.email()
        })
    })
);

type OktaDirectoryUser = z.output<typeof userBodySchema>[number];

export class OktaDirectorySyncProvider extends IDPAPIProvider {
    async #fetchAllUsers(token: string, idpId: number) {
        const allUsers: OktaDirectoryUser[] = [];
        let nextUrl: URL | null = new URL(`${this.#idpBaseURL}/api/v1/users`);
        nextUrl.searchParams.append("limit", "500");

        while (nextUrl) {
            logger.debug(`Fetching URL: ${nextUrl}`);
            // `Response` type declaration is needed here because
            // `nextUrl` type is reevaluated later down the line and would cause
            //  a circular type error here
            const res: Response = await fetch(nextUrl, {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            });

            const body: any = await res.json().catch(() => ({}));
            if (!res.ok) {
                const reason =
                    body.error?.message ??
                    body.error?.code ??
                    res.statusText ??
                    "no error details in response";
                throw new Error(
                    `Directory sync: Okta users request for IdP ${idpId} failed (HTTP ${res.status}): ${reason}`
                );
            }

            try {
                const response = userBodySchema.parse(body);
                allUsers.push(...response);

                // Okta returns the next page in the `link` header
                const links = res.headers
                    .get("link")
                    ?.split(",")
                    ?.map((link) => link.trim());

                const linkRegex = /^\<(.*)\>\;\ rel\=\"next\"/;
                const matches = links
                    ?.find((link) => link.endsWith('rel="next"'))
                    ?.match(linkRegex);

                nextUrl = matches ? new URL(matches[1]) : null;
            } catch (e) {
                console.dir(
                    {
                        body
                    },
                    { depth: null }
                );
                throw new Error(
                    `Directory sync: unexpected Okta users response for IdP ${idpId}: ${fromError(e).toString()}`,
                    { cause: e }
                );
            }
        }

        return allUsers;
    }
    async fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        // TODO...
        return {
            users: []
        };
    }

    externalIdFromClaims(claims: Record<string, unknown>): string | null {
        // the token `sub` is the Directory user `id`
        return claims.sub?.toString() ?? null;
    }

    async fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        // TODO...
        return [];
    }

    get #idpBaseURL() {
        const u = new URL(this.idp.idpOidcConfig.tokenUrl);
        return `${u.protocol}//${u.host}`;
    }

    toClaims(user: IDPDirectoryUser): object {
        return {
            iss: this.#idpBaseURL,
            sub: user.externalId,
            name: user.name,
            email: user.email,
            email_verified: true
        };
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
                return (await this.#fetchAllUsers(token, 10))[0].id;

                const url = new URL(`${this.#idpBaseURL}/api/v1/users`);
                url.searchParams.append("limit", "1");
                url.searchParams.append("fields", "id");

                const body = await readOrThrow(
                    url.toString(),
                    token,
                    "Okta directory users",
                    () => undefined
                    // reasonOf("User.Read.All")
                );
                console.dir(
                    {
                        body
                    },
                    { depth: null }
                );
                return body?.[0]?.id;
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

        const header = b64url(
            JSON.stringify({
                alg: "RS256",
                typ: "JWT",
                keyid: apiConfig.keyId ?? undefined
            })
        );
        const claims = b64url(
            JSON.stringify({
                iss: apiConfig.clientId,
                sub: apiConfig.clientId,
                aud: idpRes.idpOidcConfig.tokenUrl,
                iat: now,
                exp: now + 3600 //+ 300 // max 5min
            })
        );

        const signature = createSign("RSA-SHA256")
            .update(`${header}.${claims}`)
            .sign(apiConfig.privateKey, "base64url");

        const res = await fetch(idpRes.idpOidcConfig.tokenUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json"
            },
            body: new URLSearchParams({
                grant_type: "client_credentials",
                scope: "okta.users.read okta.groups.read",
                client_assertion_type:
                    "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
                client_assertion: `${header}.${claims}.${signature}`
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
                `Directory sync: Okta token request for IdP ${idpRes.idp.idpId} failed (HTTP ${res.status}): ${reason}`
            );
        }

        try {
            const tokenResponse = tokenBodySchema.parse(body);

            console.dir(
                {
                    tokenResponse
                },
                { depth: null }
            );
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

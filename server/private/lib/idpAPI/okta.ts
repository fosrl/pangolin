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
import { mapWithConcurrency } from "@server/lib/mapWithConcurrency";
import logger from "@server/logger";
import { createSign } from "crypto";
import z from "zod";
import { fromError } from "zod-validation-error";
import { decryptIDPAPIConfig } from "./config";
import { readOrThrow, runApiIntegrationTest } from "./testConnection";
import { mapDirectoryUsers, uniqueLowercase } from "./types";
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

const userSchema = z.object({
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
        login: z.string(),
        email: z.email(),
        secondEmail: z.string().nullish().optional()
    })
});

const userListBodySchema = z.array(userSchema);

const groupBodySchema = z.array(
    z.object({
        id: z.string(),
        type: z.enum(["BUILT_IN", "OKTA_GROUP", "APP_GROUP"]),
        profile: z.object({
            name: z.string(),
            description: z.string().optional()
        })
    })
);

/**
 * Okta management API errors look like
 * `{ errorCode, errorSummary, errorCauses: [{ errorSummary }] }`.
 */
function oktaErrorReason(body: any): string | undefined {
    const summary: string | undefined = body?.errorSummary ?? body?.errorCode;
    if (!summary) return undefined;

    const causes: string[] = Array.isArray(body.errorCauses)
        ? body.errorCauses
              .map((cause: any) => cause?.errorSummary)
              .filter(Boolean)
        : [];
    return causes.length ? `${summary} (${causes.join("; ")})` : summary;
}

type OktaDirectoryUser = z.output<typeof userSchema>;
type OktaDirectoryGroup = z.output<typeof groupBodySchema>[number];

function toDirectoryUser(user: OktaDirectoryUser): IDPDirectoryUser {
    const fullName = [user.profile.firstName, user.profile.lastName]
        .filter(Boolean)
        .join(" ");
    return {
        externalId: user.id,
        username: user.profile.login,
        email: user.profile.email,
        emailAliases: uniqueLowercase([
            user.profile.email,
            user.profile.secondEmail
        ]),
        name: fullName || user.profile.login,
        enabled: user.status !== "DEPROVISIONED" && user.status !== "SUSPENDED",
        groups: []
    };
}

export class OktaDirectorySyncProvider extends IDPAPIProvider {
    // number of groups whose members are fetched in parallel
    #MEMBERS_FETCH_CONCURRENCY = 5;
    // retries on rate limiting (429) and transient server errors (5xx)
    #MAX_RETRIES = 3;
    // upper bound on a single wait, in case Okta's reset time is far off
    #MAX_RETRY_DELAY_MS = 60_000;

    async #fetchWithRetry(url: URL, token: string): Promise<Response> {
        for (let attempt = 0; ; attempt++) {
            const res = await fetch(url, {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            });

            const retryable = res.status === 429 || res.status >= 500;
            if (!retryable || attempt >= this.#MAX_RETRIES) {
                return res;
            }

            // Okta sends the unix time (in seconds) at which the rate limit
            // window resets; otherwise fall back to exponential backoff
            const resetAt = Number(res.headers.get("x-rate-limit-reset"));
            const untilReset = resetAt > 0 ? resetAt * 1000 - Date.now() : 0;
            const delayMs = Math.min(
                untilReset > 0 ? untilReset + 1000 : 2 ** attempt * 1000,
                this.#MAX_RETRY_DELAY_MS
            );
            logger.warn(
                `Directory sync: Okta returned HTTP ${res.status}, retrying in ${delayMs}ms`
            );
            await res.body?.cancel();
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }

    async #fetchAllPages<T>({
        url,
        token,
        idpId,
        label,
        parse
    }: {
        url: string;
        token: string;
        idpId: number;
        label: string;
        parse: (body: unknown) => T[];
    }): Promise<T[]> {
        let nextUrl: URL | null = new URL(url);
        nextUrl.searchParams.append("limit", "500");

        const allItems: T[] = [];
        while (nextUrl) {
            logger.debug(`Fetching URL: ${nextUrl}`);
            // `Response` type declaration is needed here because
            // `nextUrl` type is reevaluated later down the line and would cause
            //  a circular type error here
            const res: Response = await this.#fetchWithRetry(nextUrl, token);

            const body: any = await res.json().catch(() => ({}));
            if (!res.ok) {
                const reason =
                    oktaErrorReason(body) ??
                    res.statusText ??
                    "no error details in response";
                throw new Error(
                    `Directory sync: Okta request ${label} for IdP ${idpId} failed (HTTP ${res.status}): ${reason}`
                );
            }

            try {
                const response = parse(body);
                allItems.push(...response);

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
                throw new Error(
                    `Directory sync: unexpected Okta response ${label} for IdP ${idpId}: ${fromError(e).toString()}`,
                    { cause: e }
                );
            }
        }
        return allItems;
    }

    async findDirectoryUserByEmail(
        email: string
    ): Promise<IDPDirectoryUser | null> {
        const url = new URL(`${this.#idpBaseURL}/api/v1/users`);
        url.searchParams.set(
            "search",
            `profile.email eq "${email}" or profile.secondEmail eq "${email}" or profile.login eq "${email}"`
        );

        const token = await this.#getToken(
            this.idp,
            this.#getAPIConfig(this.idp)
        );

        const res = await this.#fetchWithRetry(url, token);
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) {
            const reason =
                oktaErrorReason(body) ??
                res.statusText ??
                "no error details in response";
            throw new Error(
                `Directory sync: Okta request 'search user by email' for IdP ${this.idp.idp.idpId} failed (HTTP ${res.status}): ${reason}`
            );
        }

        const userList = userListBodySchema.parse(body);

        if (userList.length === 0) {
            return null;
        }

        let user = userList[0];

        if (userList.length > 1) {
            // the search also matches second emails and logins: prefer the user with this email
            const usersWithSameEmail = userList.filter(
                (u) => u.profile.email.toLowerCase() === email.toLowerCase()
            );
            if (usersWithSameEmail.length !== 1) {
                // too many users with the same email
                throw new Error(
                    `Several users in the directory have the email ${email}`
                );
            }

            user = usersWithSameEmail[0];
        }

        return toDirectoryUser(user);
    }

    async #fetchAllUsers(token: string, idpId: number) {
        // by default Okta User endpoitn do not return users with status `DEPROVISIONNED`
        return this.#fetchAllPages<OktaDirectoryUser>({
            url: `${this.#idpBaseURL}/api/v1/users`,
            idpId,
            label: "all users",
            parse: (body) => {
                return userListBodySchema.parse(body);
            },
            token
        });
    }

    async #fetchAllGroups(token: string, idpId: number) {
        return this.#fetchAllPages<OktaDirectoryGroup>({
            idpId,
            label: "all groups",
            parse: (body) => {
                return groupBodySchema.parse(body);
            },
            token,
            url: `${this.#idpBaseURL}/api/v1/groups`
        });
    }

    async fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        // 0. fetch idp and check that it is valid
        const idpRes = this.idp;

        const idpId = idpRes.idp.idpId;
        const apiConfig = this.#getAPIConfig(idpRes);

        // 1. get access token
        const token = await this.#getToken(idpRes, apiConfig);

        // 2. get user & groups
        const [users, groups] = await Promise.all([
            this.#fetchAllUsers(token, idpId),
            this.#fetchAllGroups(token, idpId)
        ]);

        const { users: directoryUsers, failedUserCount } = mapDirectoryUsers(
            users,
            toDirectoryUser,
            (user, error) =>
                logger.error(
                    `Directory sync: couldn't read Okta user ${user.profile.login} (id: ${user.id}) for IdP ${idpId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                )
        );

        // 3. get group members
        const allGroupMembers = await mapWithConcurrency(
            groups,
            this.#MEMBERS_FETCH_CONCURRENCY,
            (group) => {
                return this.#fetchAllPages<OktaDirectoryUser>({
                    url: `${this.#idpBaseURL}/api/v1/groups/${encodeURIComponent(group.id)}/users`,
                    token,
                    idpId,
                    label: `members of ${group.id}`,
                    parse: (body) => userListBodySchema.parse(body)
                });
            }
        );

        groups.forEach((group, index) => {
            const memberUserIds = new Set(
                allGroupMembers[index].map((member) => member.id)
            );
            for (const userId of memberUserIds) {
                directoryUsers[userId]?.groups.push({
                    id: group.id,
                    displayName: group.profile.name
                });
            }
        });
        return {
            users: Object.values(directoryUsers),
            failedUserCount
        };
    }

    externalIdFromClaims(claims: Record<string, unknown>): string | null {
        // the token `sub` is the Directory user `id`
        return claims.sub?.toString() ?? null;
    }

    async fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        const idpId = this.idp.idp.idpId;
        const token = await this.#getToken(
            this.idp,
            this.#getAPIConfig(this.idp)
        );

        const allGroups = await this.#fetchAllPages<OktaDirectoryGroup>({
            url: `${this.#idpBaseURL}/api/v1/users/${encodeURIComponent(user.externalId)}/groups`,
            idpId,
            label: "all groups",
            parse: (body) => {
                return groupBodySchema.parse(body);
            },
            token
        });

        return allGroups.map((group) => ({
            id: group.id,
            displayName: group.profile.name
        }));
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
            email_verified: true,
            groups: user.groups.map((g) => g.id),
            groupNames: user.groups.map((g) => g.displayName)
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
        return runApiIntegrationTest({
            getToken: () =>
                this.#getToken(this.idp, this.#getAPIConfig(this.idp)),
            readUsers: async (token) => {
                const url = new URL(`${this.#idpBaseURL}/api/v1/users`);
                url.searchParams.append("limit", "1");
                url.searchParams.append("fields", "id");

                const body = await readOrThrow({
                    url: url.toString(),
                    token,
                    label: "Okta directory users",
                    reasonOf: oktaErrorReason
                });

                return body?.[0]?.id;
            },
            readGroups: async (token) => {
                const url = new URL(`${this.#idpBaseURL}/api/v1/groups`);
                url.searchParams.append("limit", "1");
                url.searchParams.append("fields", "id");

                const body = await readOrThrow({
                    url: url.toString(),
                    token,
                    label: "Okta directory groups",
                    reasonOf: oktaErrorReason
                });
                return body?.[0]?.id;
            },
            readUserGroups: async (token, userId) => {
                const url = new URL(
                    `${this.#idpBaseURL}/api/v1/users/${encodeURIComponent(userId)}/groups`
                );
                url.searchParams.append("limit", "1");
                url.searchParams.append("fields", "id");

                return readOrThrow({
                    url: url.toString(),
                    token,
                    label: "Okta directory user groups",
                    reasonOf: oktaErrorReason
                });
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

        // we don't take `tokenUrl` here because
        // for managing users, we need the Org token URL
        // And the tokenUrl may have be the token url for a custom server
        const tokenUrl = `${this.#idpBaseURL}/oauth2/v1/token`;

        const header = b64url(
            JSON.stringify({
                alg: "RS256",
                typ: "JWT",
                kid: apiConfig.keyId ?? undefined
            })
        );
        const claims = b64url(
            JSON.stringify({
                iss: apiConfig.clientId,
                sub: apiConfig.clientId,
                aud: tokenUrl,
                iat: now,
                exp: now + 3600 // 1h
            })
        );

        const signature = createSign("RSA-SHA256")
            .update(`${header}.${claims}`)
            .sign(apiConfig.privateKey, "base64url");

        const res = await fetch(tokenUrl, {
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

            logger.debug(
                `Got access token (expires in: ${tokenResponse.expires_in}s)`
            );

            return tokenResponse.access_token;
        } catch (e) {
            throw new Error(
                `Directory sync: unexpected Okta token response for IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }
}

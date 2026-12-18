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
import { readOrThrow, runApiIntegrationTest } from "./testConnection";
import { decryptIDPAPIConfig } from "./config";
import { jumpcloudRegion } from "@server/lib/idp/jumpcloudRegions";

const tokenBodySchema = z.object({
    expires_in: z.int(),
    access_token: z.string()
});

const userListBodySchema = z.object({
    totalCount: z.int(),
    results: z.array(
        z.object({
            id: z.string(),
            username: z.string(),
            state: z.enum(["STAGED", "ACTIVATED", "SUSPENDED", "DELETED"]),
            displayname: z.string().optional(),
            firstname: z.string().optional(),
            middlename: z.string().optional(),
            lastname: z.string().optional(),
            email: z.email(),
            alternateEmail: z.email().optional()
        })
    )
});

const groupListBodySchema = z.array(
    z.object({
        id: z.string(),
        name: z.string()
    })
);

const userGroupMembershipsBodySchema = z.array(
    z.object({
        id: z.string(),
        type: z.literal("user_group"),
        compiledAttributes: z.object({
            ldapGroups: z.array(
                z.object({
                    name: z.string()
                })
            )
        })
    })
);

type JumpCloudUserList = z.output<typeof userListBodySchema>["results"];
type JumpCloudUserGroup = z.output<typeof groupListBodySchema>[number];

export class JumpcloudDirectorySyncProvider extends IDPAPIProvider {
    get #jumpcloudAPIBaseUrl() {
        const region = jumpcloudRegion(this.idp.idpOidcConfig.authUrl);
        const regionMap = {
            us: "https://console.jumpcloud.com/api",
            in: "https://console.in.jumpcloud.com/api",
            eu: "https://console.eu.jumpcloud.com/api"
        } satisfies Record<NonNullable<typeof region>, string>;
        return regionMap[region || "us"];
    }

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

    #headers(token: string, orgId?: string): HeadersInit {
        return {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            // a multi-tenant portal admin picks the organization to read
            ...(orgId ? { "X-Org-Id": orgId } : {})
        };
    }

    /**
     * Follows `skip`/`limit` pagination until `totalCount` items are read. When
     * `parse` gives no total, stops at the first page that isn't full.
     */
    async #fetchAllPages<T>({
        url,
        token,
        orgId,
        idpId,
        label,
        parse
    }: {
        url: string;
        token: string;
        orgId?: string;
        idpId: number;
        label: string;
        parse: (
            body: unknown,
            headers: Headers
        ) => { items: T[]; totalCount: number | null };
    }): Promise<T[]> {
        const limit = 100;
        const nextUrl = new URL(url);
        nextUrl.searchParams.set("limit", limit.toString());

        const allItems: T[] = [];
        while (true) {
            nextUrl.searchParams.set("skip", allItems.length.toString());
            logger.debug(`Fetching URL: ${nextUrl}`);
            const res = await fetch(nextUrl, {
                headers: this.#headers(token, orgId)
            });

            const body: any = await res.json().catch(() => ({}));
            if (!res.ok) {
                const reason =
                    body.error_description ??
                    body.message ??
                    body.error ??
                    res.statusText ??
                    "no error details in response";
                throw new Error(
                    `Directory sync: Jumpcloud request ${label} for IdP ${idpId} failed (HTTP ${res.status}): ${reason}`
                );
            }

            let page: { items: T[]; totalCount: number | null };
            try {
                page = parse(body, res.headers);
            } catch (e) {
                throw new Error(
                    `Directory sync: unexpected Jumpcloud response ${label} for IdP ${idpId}: ${fromError(e).toString()}`,
                    { cause: e }
                );
            }
            allItems.push(...page.items);

            // Stops if the page is empty or the page is not full
            // if the page is full, we check that we haven't already fetched all items
            const done =
                page.items.length === 0 ||
                (page.totalCount !== null
                    ? allItems.length >= page.totalCount
                    : page.items.length < limit);
            if (done) {
                return allItems;
            }
        }
    }

    #fetchAllUsers(token: string, idpId: number, orgId?: string) {
        // jumpcloud doesn't support system users in `/v2` suffix
        return this.#fetchAllPages({
            url: `${this.#jumpcloudAPIBaseUrl}/systemusers`,
            token,
            orgId,
            idpId,
            label: "users",
            parse: (body) => {
                const res = userListBodySchema.parse(body);
                return { items: res.results, totalCount: res.totalCount };
            }
        });
    }

    #fetchAllGroups(token: string, idpId: number, orgId?: string) {
        // v2 returns a bare array, the total is in `X-Total-Count`
        return this.#fetchAllPages({
            url: `${this.#jumpcloudAPIBaseUrl}/v2/usergroups`,
            token,
            orgId,
            idpId,
            label: "groups",
            parse: (body, headers) => {
                const total = Number(headers.get("X-Total-Count") ?? NaN);
                return {
                    items: groupListBodySchema.parse(body),
                    totalCount: !Number.isNaN(total) ? total : null
                };
            }
        });
    }

    fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        throw new Error("Method not implemented.");
    }

    async fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        const apiConfig = this.#getAPIConfig(this.idp);
        const allGroups = await this.#fetchAllPages({
            url: `${this.#jumpcloudAPIBaseUrl}/v2/users/${encodeURIComponent(user.externalId)}/memberof`,
            token: await this.#getToken(this.idp, apiConfig),
            orgId: apiConfig.orgId,
            idpId: this.idp.idp.idpId,
            label: "groups",
            parse: (body, headers) => {
                const total = Number(headers.get("X-Total-Count") ?? NaN);
                return {
                    items: userGroupMembershipsBodySchema.parse(body),
                    totalCount: !Number.isNaN(total) ? total : null
                };
            }
        });
        return allGroups.map((g) => ({
            id: g.id,
            displayName: g.compiledAttributes.ldapGroups[0].name
        }));
    }

    findDirectoryUserByEmail(email: string): Promise<IDPDirectoryUser | null> {
        throw new Error("Method not implemented.");
    }

    testConnection(): Promise<IdpApiTestResult> {
        return runApiIntegrationTest({
            getToken: () =>
                this.#getToken(this.idp, this.#getAPIConfig(this.idp)),
            readUsers: async (token) => {
                const apiConfig = this.#getAPIConfig(this.idp);
                const body = await readOrThrow({
                    url: `${this.#jumpcloudAPIBaseUrl}/systemusers?limit=1`,
                    token,
                    label: "Jumpcloud directory users",
                    reasonOf: () => "jumpcloud error",
                    extraHeaders: apiConfig.orgId
                        ? {
                              "X-Org-id": apiConfig.orgId
                          }
                        : undefined
                });
                return body.results?.[0].id;
            },
            readGroups: async (token) => {
                const apiConfig = this.#getAPIConfig(this.idp);
                const body = await readOrThrow({
                    url: `${this.#jumpcloudAPIBaseUrl}/v2/usergroups?limit=1`,
                    token,
                    label: "Jumpcloud directory groups",
                    reasonOf: () => "jumpcloud error",
                    extraHeaders: apiConfig.orgId
                        ? {
                              "X-Org-id": apiConfig.orgId
                          }
                        : undefined
                });

                return body?.[0].id;
            },
            readUserGroups: async (token, userId) => {
                const apiConfig = this.#getAPIConfig(this.idp);

                const body = await readOrThrow({
                    url: `${this.#jumpcloudAPIBaseUrl}/v2/users/${encodeURIComponent(userId)}/memberof`,
                    token,
                    label: "Jumpcloud user groups",
                    reasonOf: () => "jumpcloud error",
                    extraHeaders: apiConfig.orgId
                        ? {
                              "X-Org-id": apiConfig.orgId
                          }
                        : undefined
                });

                console.dir({ body }, { depth: null });

                return body;
            }
        });
    }
}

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
import { mapDirectoryUsers, uniqueLowercase } from "./types";
import { mapWithConcurrency } from "@server/lib/mapWithConcurrency";
import { decryptIDPAPIConfig } from "./config";
import { jumpcloudRegion } from "@server/lib/idp/jumpcloudRegions";

const tokenBodySchema = z.object({
    expires_in: z.int(),
    access_token: z.string()
});

// optional profile fields come back as null or "" when unset
const jumpcloudUserSchema = z.object({
    id: z.string(),
    username: z.string(),
    // STAGED = not activated yet. Any other value is accepted, as a disabled user
    state: z
        .enum(["STAGED", "ACTIVATED", "SUSPENDED"])
        .or(z.string())
        .nullish(),
    suspended: z.boolean().nullish(),
    displayname: z.string().nullish(),
    firstname: z.string().nullish(),
    lastname: z.string().nullish(),
    email: z.string().nullish(),
    alternateEmail: z.string().nullish()
});

const userListBodySchema = z.object({
    totalCount: z.int(),
    results: z.array(jumpcloudUserSchema)
});

const groupListBodySchema = z.array(
    z.object({
        id: z.string(),
        name: z.string()
    })
);

/** `memberof` results: only the IDs, names need the group list. */
const graphObjectListBodySchema = z.array(
    z.object({
        id: z.string(),
        type: z.string()
    })
);

type JumpcloudUser = z.output<typeof jumpcloudUserSchema>;

function jumpcloudErrorReason(body: any): string | undefined {
    return body?.message ?? body?.error_description ?? body?.error;
}

function toDirectoryUser(user: JumpcloudUser): IDPDirectoryUser {
    const fullName = [user.firstname, user.lastname].filter(Boolean).join(" ");
    return {
        externalId: user.id,
        username: user.username,
        email: user.email || null,
        emailAliases: uniqueLowercase([user.email, user.alternateEmail]),
        name: user.displayname || fullName || user.username,
        enabled: user.state === "ACTIVATED" && !user.suspended,
        groups: []
    };
}

export class JumpcloudDirectorySyncProvider extends IDPAPIProvider {
    // number of groups whose members are fetched in parallel
    #MEMBERS_FETCH_CONCURRENCY = 5;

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
                `Directory sync: invalid directory sync config for JumpCloud IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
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
            const reason =
                body.error_description ??
                body.error ??
                res.statusText ??
                "no error details in response";

            throw new Error(
                `Directory sync: Jumpcloud token request for IdP ${idpRes.idp.idpId} failed (HTTP ${res.status}): ${reason}`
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
                `Directory sync: unexpected Jumpcloud token response for IdP ${idpRes.idp.idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }
    }

    #headers(token: string, orgId?: string): HeadersInit {
        return {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            ...(orgId ? { "x-org-id": orgId } : {})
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
                    jumpcloudErrorReason(body) ??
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
            parse: (body, headers) => ({
                items: groupListBodySchema.parse(body),
                totalCount: Number(headers.get("X-Total-Count") ?? NaN) || null
            })
        });
    }

    /** IDs of the users directly in a group. */
    #fetchGroupMemberIds(
        token: string,
        idpId: number,
        groupId: string,
        orgId?: string
    ) {
        return this.#fetchAllPages({
            url: `${this.#jumpcloudAPIBaseUrl}/v2/usergroups/${encodeURIComponent(groupId)}/membership`,
            token,
            orgId,
            idpId,
            label: `members of group ${groupId}`,
            parse: (body, headers) => ({
                items: graphObjectListBodySchema
                    .parse(body)
                    .filter((member) => member.type === "user")
                    .map((member) => member.id),
                totalCount: Number(headers.get("X-Total-Count") ?? NaN) || null
            })
        });
    }

    async fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        const idpId = this.idp.idp.idpId;
        const apiConfig = this.#getAPIConfig(this.idp);
        const token = await this.#getToken(this.idp, apiConfig);

        const [users, groups] = await Promise.all([
            this.#fetchAllUsers(token, idpId, apiConfig.orgId),
            this.#fetchAllGroups(token, idpId, apiConfig.orgId)
        ]);

        const { users: directoryUsers, failedUserCount } = mapDirectoryUsers(
            users,
            toDirectoryUser,
            (user, error) =>
                logger.error(
                    `Directory sync: couldn't read JumpCloud user ${user.username} (id: ${user.id}) for IdP ${idpId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                )
        );

        const groupMembersUserIds = await mapWithConcurrency(
            groups,
            this.#MEMBERS_FETCH_CONCURRENCY,
            (group) =>
                this.#fetchGroupMemberIds(
                    token,
                    idpId,
                    group.id,
                    apiConfig.orgId
                )
        );

        groups.forEach((group, index) => {
            for (const userId of new Set(groupMembersUserIds[index])) {
                directoryUsers[userId]?.groups.push({
                    id: group.id,
                    displayName: group.name
                });
            }
        });

        return {
            users: Object.values(directoryUsers),
            failedUserCount
        };
    }

    async fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        const idpId = this.idp.idp.idpId;
        const apiConfig = this.#getAPIConfig(this.idp);
        const token = await this.#getToken(this.idp, apiConfig);

        // `memberof` has the group IDs, but not their names
        const [memberOf, groups] = await Promise.all([
            this.#fetchAllPages({
                url: `${this.#jumpcloudAPIBaseUrl}/v2/users/${encodeURIComponent(user.externalId)}/memberof`,
                token,
                orgId: apiConfig.orgId,
                idpId,
                label: `groups of user ${user.externalId}`,
                parse: (body, headers) => ({
                    items: graphObjectListBodySchema
                        .parse(body)
                        .filter((group) => group.type === "user_group"),
                    totalCount:
                        Number(headers.get("X-Total-Count") ?? NaN) || null
                })
            }),
            this.#fetchAllGroups(token, idpId, apiConfig.orgId)
        ]);

        const names = new Map(groups.map((group) => [group.id, group.name]));
        const groupIds = new Set(memberOf.map((group) => group.id));
        return [...groupIds].map((id) => ({
            id,
            displayName: names.get(id) ?? null
        }));
    }

    async findDirectoryUserByEmail(
        email: string
    ): Promise<IDPDirectoryUser | null> {
        const idpId = this.idp.idp.idpId;
        const apiConfig = this.#getAPIConfig(this.idp);
        const token = await this.#getToken(this.idp, apiConfig);

        const url = new URL(`${this.#jumpcloudAPIBaseUrl}/systemusers`);
        url.searchParams.set("filter[or][0]", `email:$eq:${email}`);
        url.searchParams.set("filter[or][1]", `alternateEmail:$eq:${email}`);
        // enough to spot two users with this email next to alternate-email matches
        url.searchParams.set("limit", "10");

        const res = await fetch(url, {
            headers: this.#headers(token, apiConfig.orgId)
        });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) {
            const reason =
                jumpcloudErrorReason(body) ??
                res.statusText ??
                "no error details in response";
            throw new Error(
                `Directory sync: Jumpcloud user lookup for IdP ${idpId} failed (HTTP ${res.status}): ${reason}`
            );
        }

        let users: JumpcloudUser[];
        try {
            users = userListBodySchema.parse(body).results;
        } catch (e) {
            throw new Error(
                `Directory sync: unexpected Jumpcloud user lookup response for IdP ${idpId}: ${fromError(e).toString()}`,
                { cause: e }
            );
        }

        if (users.length === 0) {
            return null;
        }

        let user = users[0];
        if (users.length > 1) {
            // this email can be another user's alternate email: prefer the user with this email
            const usersWithSameEmail = users.filter(
                (u) => u.email?.toLowerCase() === email.toLowerCase()
            );
            if (usersWithSameEmail.length !== 1) {
                throw new Error(
                    `Several users in the directory have the email ${email}`
                );
            }
            user = usersWithSameEmail[0];
        }
        return toDirectoryUser(user);
    }

    testConnection(): Promise<IdpApiTestResult> {
        return runApiIntegrationTest({
            getToken: () =>
                this.#getToken(this.idp, this.#getAPIConfig(this.idp)),
            readUsers: async (token) => {
                const apiConfig = this.#getAPIConfig(this.idp);
                const sp = new URLSearchParams({
                    limit: "1",
                    fields: "id"
                });
                const body = await readOrThrow({
                    url: `${this.#jumpcloudAPIBaseUrl}/systemusers?${sp.toString()}`,
                    token,
                    label: "Jumpcloud directory users",
                    reasonOf: jumpcloudErrorReason,
                    extraHeaders: apiConfig.orgId
                        ? {
                              "X-Org-id": apiConfig.orgId
                          }
                        : undefined
                });
                return body?.results?.[0]?.id;
            },
            readGroups: async (token) => {
                const apiConfig = this.#getAPIConfig(this.idp);
                const body = await readOrThrow({
                    url: `${this.#jumpcloudAPIBaseUrl}/v2/usergroups?limit=1`,
                    token,
                    label: "Jumpcloud directory groups",
                    reasonOf: jumpcloudErrorReason,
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
                    reasonOf: jumpcloudErrorReason,
                    extraHeaders: apiConfig.orgId
                        ? {
                              "X-Org-id": apiConfig.orgId
                          }
                        : undefined
                });

                return body;
            }
        });
    }
}

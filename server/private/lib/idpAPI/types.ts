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

import type { Idp, IdpOidcConfig } from "@server/db";

// Provider-neutral shapes used by the directory sync engine (runSync.ts).
// Each provider (Azure, Google, ...) turns its API into these.

export type IDPGroup = {
    /** Stable provider group ID. */
    id: string;
    displayName: string | null;
};

export type IDPDirectoryUser = {
    /** Stable provider user ID (Entra object ID, Google directory ID). */
    externalId: string;
    /** Provider default (the email). Sync computes `users.username` from `identifierPath` on the claims instead. */
    username: string;
    email: string | null;
    /**
     * Every address the user is known by (primary email, aliases, UPN...),
     * lower-cased. Used to find users stored under their email before 1.28.
     */
    emailAliases?: string[];
    name: string | null;
    /** False when the account is disabled or suspended in the directory. */
    enabled: boolean;
    /** Every group the user belongs to, nested memberships included. */
    groups: IDPGroup[];
};

export type IDPDirectoryFetchResult = {
    users: IDPDirectoryUser[];
    failedUserCount: number;
};

export type DirectoryFetchContext = {
    /** `idpOrg.syncRoleMapping`, same format as the JIT `roleMapping`. */
    roleMapping: string | null;
    /** `idpOidcConfig.identifierPath`, evaluated on the claims to compute `users.username`. */
    identifierPath: string;
};

/** One step of the API integration test, in order: a later step only runs when the token works. */
export type IdpApiTestCheck = {
    /** `userGroups`: the per-user group lookup of sign-in, on the first user read. */
    check: "token" | "users" | "groups" | "userGroups";
    ok: boolean;
    /** Provider error, when `ok` is false. */
    error?: string;
};

export type IdpApiTestResult = {
    ok: boolean;
    checks: IdpApiTestCheck[];
};

/** Providers only need the IdP and its OIDC config, global IdPs may have no `idpOrg` row. */
export type IDPAPIProviderIdp = { idp: Idp; idpOidcConfig: IdpOidcConfig };

export abstract class IDPAPIProvider {
    constructor(public readonly idp: IDPAPIProviderIdp) {}

    abstract fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult>;

    abstract fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]>;

    abstract toClaims(user: IDPDirectoryUser): object;

    /**
     * The directory user known by `email` (primary address or an alias), for
     * adding a user manually without their permanent ID. `null` when no user
     * has that address. Throws when the address matches several users. The
     * returned user has no `groups`.
     */
    abstract findDirectoryUserByEmail(
        email: string
    ): Promise<IDPDirectoryUser | null>;

    /**
     * Checks the saved credentials: a fresh access token (never the cached one),
     * then reading one user and one group, the permissions sync needs.
     */
    abstract testConnection(): Promise<IdpApiTestResult>;

    /** Reads the provider's immutable user ID (`externalId`) from ID token claims. */
    abstract externalIdFromClaims(
        claims: Record<string, unknown>
    ): string | null;
}

/** For `IDPDirectoryUser.emailAliases`: the non-empty values, lower-cased, without repeats. */
export function uniqueLowercase(
    values: (string | null | undefined)[]
): string[] {
    return [
        ...new Set(
            values
                .filter((v): v is string => typeof v === "string" && v !== "")
                .map((v) => v.toLowerCase())
        )
    ];
}

/**
 * Turns the provider's users into directory users one by one, keyed by
 * provider ID. A user that throws is passed to `onError` and counted instead
 * of failing the whole read, so one bad entry doesn't stop sync for everyone.
 */
export function mapDirectoryUsers<T extends { id: string }>(
    providerUsers: T[],
    toDirectoryUser: (user: T) => IDPDirectoryUser,
    onError: (user: T, error: unknown) => void
): { users: Record<string, IDPDirectoryUser>; failedUserCount: number } {
    const users: Record<string, IDPDirectoryUser> = {};
    let failedUserCount = 0;
    for (const user of providerUsers) {
        try {
            users[user.id] = toDirectoryUser(user);
        } catch (error) {
            failedUserCount++;
            onError(user, error);
        }
    }
    return { users, failedUserCount };
}

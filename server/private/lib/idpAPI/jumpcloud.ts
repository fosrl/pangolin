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

import type { JumpcloudIDPAPIConfig } from "@app/lib/idpApiConfig";
import {
    IDPAPIProvider,
    type IDPAPIProviderIdp,
    type IdpApiTestResult,
    type IDPDirectoryFetchResult,
    type IDPDirectoryUser,
    type IDPGroup
} from "./types";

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

    /**
     * Gets a new access token on every call. Not cached: a per-node cache would
     * keep serving an old one after the IdP's credentials change.
     */
    async #getToken(
        idpRes: IDPAPIProviderIdp,
        apiConfig: JumpcloudIDPAPIConfig
    ): Promise<string> {
        const key = btoa(`${apiConfig.clientId}:${apiConfig.clientSecret}`);
        return "null";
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
        throw new Error("Method not implemented.");
    }
}

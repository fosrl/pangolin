import {
    IDPAPIProvider,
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

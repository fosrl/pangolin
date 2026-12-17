import {
    IDPAPIProvider,
    type IdpApiTestResult,
    type IDPDirectoryFetchResult,
    type IDPDirectoryUser,
    type IDPGroup
} from "./types";

export class JumpcloudDirectorySyncProvider extends IDPAPIProvider {
    fetchAllDirectoryUsers(): Promise<IDPDirectoryFetchResult> {
        throw new Error("Method not implemented.");
    }
    fetchUserGroups(
        user: Pick<IDPDirectoryUser, "externalId">
    ): Promise<IDPGroup[]> {
        throw new Error("Method not implemented.");
    }
    toClaims(user: IDPDirectoryUser): object {
        throw new Error("Method not implemented.");
    }
    findDirectoryUserByEmail(email: string): Promise<IDPDirectoryUser | null> {
        throw new Error("Method not implemented.");
    }
    testConnection(): Promise<IdpApiTestResult> {
        throw new Error("Method not implemented.");
    }
    externalIdFromClaims(claims: Record<string, unknown>): string | null {
        throw new Error("Method not implemented.");
    }
}

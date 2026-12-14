import type { Idp, IdpOidcConfig } from "@server/db";

export type ResolvedDirectoryUser = {
    /** `users.username`: the IdP's identifier path evaluated on the directory user. */
    username: string;
    email: string | null;
    name: string | null;
    /** False when the account is disabled or suspended in the directory. */
    enabled: boolean;
};

export type ResolveDirectoryUserResult =
    | { success: true; user: ResolvedDirectoryUser }
    | {
          success: false;
          reason:
              /** The variant has no API integration, the build doesn't include it, or it's off. */
              | "notAvailable"
              /** The plan doesn't include the API integration. */
              | "notEntitled"
              /** No directory user has this email. */
              | "notFound"
              /** The directory user has no value at the identifier path. */
              | "noIdentifier"
              /** The API call failed or the email matches several users. */
              | "failed";
          error: string;
      };

/**
 * Looks up the user with this email in the IdP's directory, to add them by
 * email when the IdP identifies users by a permanent ID.
 * The IdP API integration is not part of the open-source build.
 */
export async function resolveDirectoryUserByEmail(
    _idp: { idp: Idp; idpOidcConfig: IdpOidcConfig },
    _orgId: string,
    _email: string
): Promise<ResolveDirectoryUserResult> {
    return {
        success: false,
        reason: "notAvailable",
        error: "Looking up users by email needs the identity provider's API integration, which isn't available in this edition"
    };
}

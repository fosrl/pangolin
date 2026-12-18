import config from "@server/lib/config";
import { decrypt } from "@server/lib/crypto";
import type { IdpOidcConfig } from "@server/db";

export type OidcIdpVariant = "oidc" | "google" | "azure" | "okta";

const variantIdentifierPath = {
    azure: "oid",
    oidc: "sub",
    google: "sub",
    okta: "sub"
} satisfies Record<OidcIdpVariant, string>;

/**
 * OIDC config for a new IdP whose client isn't set yet (created from just a
 * name and type, then configured on its OAuth tab). Google's endpoints are
 * fixed; Azure's need the tenant ID and generic OIDC's are entered later.
 */
export function oidcClientDefaults(variant: OidcIdpVariant) {
    return {
        authUrl:
            variant === "google"
                ? "https://accounts.google.com/o/oauth2/v2/auth"
                : "",
        tokenUrl:
            variant === "google" ? "https://oauth2.googleapis.com/token" : "",
        // immutable user IDs, stored as the username (`sub` is pairwise per app in Entra)
        identifierPath: variantIdentifierPath[variant],
        emailPath: "email",
        namePath: "name",
        scopes: "openid profile email"
    };
}

/** The OAuth client is set: sign-ins can be started with this IdP. */
export function isOidcClientConfigured(
    oidcConfig: Pick<IdpOidcConfig, "clientId" | "authUrl" | "tokenUrl">
): boolean {
    if (!oidcConfig.authUrl || !oidcConfig.tokenUrl) {
        return false;
    }
    try {
        const key = config.getRawConfig().server.secret!;
        return decrypt(oidcConfig.clientId, key).length > 0;
    } catch {
        return false;
    }
}

/** Shown when a sign-in is started with an IdP whose client isn't set. */
export const OIDC_CLIENT_NOT_CONFIGURED_MESSAGE =
    "This identity provider isn't configured yet. Ask your administrator to finish setting it up.";

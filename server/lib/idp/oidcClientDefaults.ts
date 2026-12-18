import config from "@server/lib/config";
import { decrypt } from "@server/lib/crypto";
import type { IdpOidcConfig } from "@server/db";
import { jumpcloudUrls } from "./jumpcloudRegions";

export type OidcIdpVariant = "oidc" | "google" | "azure" | "jumpcloud" | "okta";

/**
 * OIDC config for a new IdP whose client isn't set yet (created from just a
 * name and type, then configured on its OAuth tab). Google's endpoints are
 * fixed; JumpCloud's start on the US region; Azure's need the tenant ID and
 * generic OIDC's are entered later.
 */
export function oidcClientDefaults(variant: OidcIdpVariant) {
    let authUrl = "";
    let tokenUrl = "";
    if (variant === "google") {
        authUrl = "https://accounts.google.com/o/oauth2/v2/auth";
        tokenUrl = "https://oauth2.googleapis.com/token";
    } else if (variant === "jumpcloud") {
        ({ authUrl, tokenUrl } = jumpcloudUrls("us"));
    }
    return {
        authUrl,
        tokenUrl,
        // immutable user IDs, stored as the username, only azure uses `oid` the reste is `sub`
        identifierPath: variant === "azure" ? "oid" : "sub",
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

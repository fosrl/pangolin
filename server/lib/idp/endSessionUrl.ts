import type { OidcIdpVariant } from "@server/lib/idp/oidcClientDefaults";

// RP-initiated logout (OpenID Connect RP-Initiated Logout 1.0): the URLs the
// browser is sent to after a Pangolin logout so the IdP session ends too.

import { jumpcloudRegion, jumpcloudUrls } from "./jumpcloudRegions";

type EndSessionConfig = {
    variant: OidcIdpVariant;
    authUrl: string;
    endSessionUrl: string | null;
};

/**
 * The IdP's end-session endpoint, or null when it has none.
 */
export function resolveEndSessionUrl(config: EndSessionConfig): string | null {
    if (config.endSessionUrl) return config.endSessionUrl;

    switch (config.variant) {
        case "azure": {
            const match = config.authUrl.match(
                /^(https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0)\/authorize\/?$/
            );
            return match ? `${match[1]}/logout` : null;
        }
        case "okta": {
            // org (/oauth2/v1) or custom (/oauth2/{id}/v1) authorization server
            const match = config.authUrl.match(
                /^(https:\/\/[^/]+\/oauth2\/(?:[^/]+\/)?v1)\/authorize\/?$/
            );
            return match ? `${match[1]}/logout` : null;
        }
        case "jumpcloud": {
            const region = jumpcloudRegion(config.authUrl);
            return region ? jumpcloudUrls(region).endSessionUrl : null;
        }
        //  Google has no end-session endpoint.
        // case "oidc":
        // case "google":
        default:
            return null;
    }
}

/**
 * The end-session URL with the logout parameters. Sends both `client_id` and
 * `id_token_hint` because providers differ in which one they require. Query
 * parameters already on the endpoint are kept.
 */
export function buildEndSessionRedirect(
    endSessionUrl: string,
    params: {
        clientId: string;
        idToken?: string | null;
        postLogoutRedirectUri: string;
    }
): string {
    const url = new URL(endSessionUrl);
    url.searchParams.set("client_id", params.clientId);
    if (params.idToken) {
        url.searchParams.set("id_token_hint", params.idToken);
    }
    url.searchParams.set(
        "post_logout_redirect_uri",
        params.postLogoutRedirectUri
    );
    return url.toString();
}

/** The URI the IdP sends the browser back to. Admins register it at the IdP. */
export function postLogoutRedirectUri(dashboardUrl: string): string {
    return new URL("/auth/login", dashboardUrl).toString();
}

/**
 * Why the RP-initiated logout settings can't be saved, or null when they can:
 * turning it on needs an end-session endpoint the IdP can be sent to.
 */
export function rpLogoutSettingsError(
    config: EndSessionConfig & { rpLogoutEnabled: boolean }
): string | null {
    if (!config.rpLogoutEnabled) return null;
    if (config.variant === "google") {
        return "Google does not support RP-initiated logout";
    }
    if (!resolveEndSessionUrl(config)) {
        return "RP-initiated logout requires an end session URL";
    }
    return null;
}

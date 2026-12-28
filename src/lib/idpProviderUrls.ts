/**
 * OAuth endpoints of the providers with their own IdP type, built from the
 * few values an admin knows (Azure tenant, Okta domain). Shared by the
 * dashboard IdP forms and the MCP server's create-IdP tools. (Google's fixed
 * endpoints are filled in by the server, see oidcClientDefaults.)
 */

/** Azure URL format: https://login.microsoftonline.com/{tenant-id}/oauth2/v2.0/authorize */
export function azureTenantId(authUrl: string | undefined): string {
    return (
        authUrl?.match(/login\.microsoftonline\.com\/([^/]+)\/oauth2/)?.[1] ??
        ""
    );
}

export function azureUrls(tenantId: string) {
    return {
        authUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`,
        tokenUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`
    };
}

/**
 * Okta URL formats:
 * - custom auth server: https://{okta-domain}/oauth2/{auth-server-id}/v1/authorize
 * - org auth server:    https://{okta-domain}/oauth2/v1/authorize (authServerId = "")
 */
export function oktaUrlParts(authUrl: string | undefined): {
    oktaDomain: string;
    authServerId: string;
} {
    const match = authUrl?.match(
        /^https?:\/\/([^/]+)\/oauth2\/(?:([^/]+)\/)?v1\//
    );
    return {
        oktaDomain: match?.[1] ?? "",
        authServerId: match?.[2] ?? ""
    };
}

/** A blank `authServerId` targets the org auth server. */
export function oktaUrls(oktaDomain: string, authServerId?: string) {
    const base = authServerId?.trim()
        ? `https://${oktaDomain}/oauth2/${authServerId.trim()}/v1`
        : `https://${oktaDomain}/oauth2/v1`;
    return {
        authUrl: `${base}/authorize`,
        tokenUrl: `${base}/token`
    };
}

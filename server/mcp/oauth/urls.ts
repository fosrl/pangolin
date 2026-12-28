import type { Request } from "express";
import config from "@server/lib/config";
import {
    INTEGRATION_API_DASHBOARD_PATH,
    INTEGRATION_API_STANDALONE_PATH
} from "@server/lib/integrationApiPaths";

/** Where the OAuth endpoints are served, on the dashboard API server. */
export const MCP_OAUTH_PATH = "/api/v1/oauth";

/** The MCP endpoint's paths: on the dashboard domain and on the standalone integration API. */
export const MCP_DASHBOARD_PATH = `${INTEGRATION_API_DASHBOARD_PATH}/mcp`;
export const MCP_STANDALONE_PATH = `${INTEGRATION_API_STANDALONE_PATH}/mcp`;
const MCP_PATHS = [MCP_DASHBOARD_PATH, MCP_STANDALONE_PATH];

export const AUTHORIZATION_SERVER_METADATA_PATH =
    "/.well-known/oauth-authorization-server";
export const PROTECTED_RESOURCE_METADATA_PATH =
    "/.well-known/oauth-protected-resource";

export function dashboardUrl(): string {
    return (config.getRawConfig().app.dashboard_url ?? "").replace(/\/+$/, "");
}

/** Pangolin is the authorization server; its issuer is the dashboard URL. */
export function issuerUrl(): string {
    return dashboardUrl();
}

export function oauthEndpointUrl(
    name: "authorize" | "token" | "register" | "revoke"
): string {
    return `${dashboardUrl()}${MCP_OAUTH_PATH}/${name}`;
}

/** The page where a signed-in admin approves or denies a client. */
export function consentPagePath(requestId: string): string {
    return `/auth/mcp/authorize/${encodeURIComponent(requestId)}`;
}

/** Whether a `resource` (RFC 8707) names one of this server's MCP endpoints. */
export function isMcpResourceUrl(resource: URL | string): boolean {
    let url: URL;
    try {
        url = typeof resource === "string" ? new URL(resource) : resource;
    } catch {
        return false;
    }
    const path = url.pathname.replace(/\/+$/, "");
    return MCP_PATHS.includes(path);
}

/**
 * The MCP endpoint's URL as the client sees it. On the dashboard domain that
 * is the dashboard URL; on the standalone integration API it comes from the
 * request (behind a proxy this needs server.trust_proxy).
 */
export function mcpResourceUrl(req: Request, mcpPath: string): string {
    if (mcpPath === MCP_DASHBOARD_PATH) {
        return `${dashboardUrl()}${MCP_DASHBOARD_PATH}`;
    }
    return `${req.protocol}://${req.get("host")}${mcpPath}`;
}

/** RFC 9728: the metadata path is the resource path under the well-known prefix. */
export function protectedResourceMetadataUrl(resourceUrl: string): string {
    const url = new URL(resourceUrl);
    return `${url.origin}${PROTECTED_RESOURCE_METADATA_PATH}${url.pathname.replace(/\/+$/, "")}`;
}

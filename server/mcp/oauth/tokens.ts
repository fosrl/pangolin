import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { Request } from "express";

/** Access tokens last an hour; clients refresh them with the refresh token. */
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
/** Refresh tokens last 30 days and are replaced on every use. */
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Authorization codes and pending consent requests last 10 minutes. */
export const AUTHORIZATION_CODE_TTL_SECONDS = 10 * 60;
export const AUTHORIZATION_REQUEST_TTL_SECONDS = 10 * 60;

/** Full access: everything the user can do as an admin. */
export const SCOPE_FULL = "mcp";
/** Read-only: only tools that read, and only GET calls. */
export const SCOPE_READ = "mcp:read";
export const SCOPE_SERVER_ADMIN = "mcp:server-admin";

export const SUPPORTED_SCOPES = [SCOPE_FULL, SCOPE_READ, SCOPE_SERVER_ADMIN];

// Prefixes tell an MCP OAuth token apart from an integration API key
// (<apiKeyId>.<secret>) without a database lookup.
const ACCESS_PREFIX = "pmcp_at_";
// assistantTokens.ts (kept here to avoid an import cycle)
const ASSISTANT_TOKEN_PREFIX = "pmcp_ds_";
const REFRESH_PREFIX = "pmcp_rt_";
const CODE_PREFIX = "pmcp_ac_";

function randomToken(prefix: string): string {
    return prefix + randomBytes(32).toString("base64url");
}

export const newAccessToken = () => randomToken(ACCESS_PREFIX);
export const newRefreshToken = () => randomToken(REFRESH_PREFIX);
export const newAuthorizationCode = () => randomToken(CODE_PREFIX);

/**
 * An MCP OAuth access token, or a dashboard assistant token
 * (assistantTokens.ts), which is accepted the same way.
 */
export function isMcpAccessToken(token: string): boolean {
    return (
        token.startsWith(ACCESS_PREFIX) ||
        token.startsWith(ASSISTANT_TOKEN_PREFIX)
    );
}

export function isMcpRefreshToken(token: string): boolean {
    return token.startsWith(REFRESH_PREFIX);
}

/**
 * Tokens and codes are 256 random bits, so a fast hash is enough: there is
 * nothing to brute-force. Only the hash is stored.
 */
export function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

/**
 * MCP OAuth tokens only work through the MCP server. The MCP server calls the
 * integration API over loopback with the agent's token plus this header,
 * whose value is a random secret that lives only in this process. The
 * integration API refuses an MCP token that arrives without it, so the token
 * can't be used as a general API credential.
 */
export const MCP_LOOPBACK_HEADER = "x-pangolin-mcp-loopback";
const loopbackSecret = randomBytes(32).toString("hex");

export function mcpLoopbackHeaders(): Record<string, string> {
    return { [MCP_LOOPBACK_HEADER]: loopbackSecret };
}

export function isMcpLoopbackRequest(req: Request): boolean {
    const raw = req.headers[MCP_LOOPBACK_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== "string") return false;
    const given = Buffer.from(value);
    const expected = Buffer.from(loopbackSecret);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

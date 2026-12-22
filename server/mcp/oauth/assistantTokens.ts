import { randomBytes } from "crypto";
import { hashToken, nowSeconds } from "./tokens";
import type { McpOAuthPrincipal } from "./provider";

/**
 * Tokens for the dashboard's AI assistant, which uses this server's own MCP
 * endpoint as the signed-in user. One is issued per chat request and
 * revoked when the request ends. They live only in this process's memory:
 * the assistant calls the MCP endpoint over loopback on the same process,
 * with the loopback header, and they're refused without it, so they never
 * work from outside. They act like an OAuth grant with full access: the user
 * in every org where they're admin, plus server admin access for server
 * admins.
 */

export const ASSISTANT_TOKEN_PREFIX = "pmcp_ds_"; // also in tokens.ts
const MAX_LIFETIME_SECONDS = 15 * 60;

export const ASSISTANT_CLIENT_ID = "pangolin-dashboard-assistant";
export const ASSISTANT_CLIENT_NAME = "Pangolin AI assistant";

const tokens = new Map<string, { userId: string; expiresAt: number }>();

export function isAssistantToken(token: string): boolean {
    return token.startsWith(ASSISTANT_TOKEN_PREFIX);
}

export function issueAssistantToken(userId: string): {
    token: string;
    revoke: () => void;
} {
    const token =
        ASSISTANT_TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const hash = hashToken(token);
    tokens.set(hash, {
        userId,
        expiresAt: nowSeconds() + MAX_LIFETIME_SECONDS
    });
    return { token, revoke: () => void tokens.delete(hash) };
}

export function verifyAssistantToken(
    token: string
): McpOAuthPrincipal | undefined {
    if (!isAssistantToken(token)) return undefined;
    const hash = hashToken(token);
    const entry = tokens.get(hash);
    if (!entry) return undefined;
    if (entry.expiresAt <= nowSeconds()) {
        tokens.delete(hash);
        return undefined;
    }
    return {
        grantId: "dashboard-assistant",
        clientId: ASSISTANT_CLIENT_ID,
        clientName: ASSISTANT_CLIENT_NAME,
        userId: entry.userId,
        readOnly: false,
        // the user is in the dashboard as themselves: a server admin gets
        // server admin access (still checked live, like an OAuth grant)
        serverAdmin: true
    };
}

/** drops tokens whose request never ended cleanly */
export function sweepAssistantTokens(): void {
    const now = nowSeconds();
    for (const [hash, entry] of tokens) {
        if (entry.expiresAt <= now) tokens.delete(hash);
    }
}

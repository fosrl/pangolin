import type { Request } from "express";
import { validateSessionToken } from "@server/auth/sessions/app";
import type { McpOAuthPrincipal } from "./provider";

/**
 * The Pangolin CLI (`pangolin api`) calls the integration API as its
 * signed-in user, on the same terms as an MCP OAuth grant and the dashboard
 * assistant: the user in every org where they're admin right now, with the
 * orgs' security policies checked against the CLI's own session, plus server
 * admin access for server admins (still checked live).
 *
 * It sends the session token it got from `pangolin login` as
 * `Authorization: Bearer pcli_<session token>`. The prefix tells it apart from
 * API keys (<apiKeyId>.<secret>) and MCP tokens. Only the header counts: the
 * integration API never reads the session cookie, so browsers can't be made
 * to call it as their user. Signing out or the session expiring ends access
 * with nothing else to revoke.
 *
 * Unlike MCP tokens, these work without the loopback header: the session is
 * already a credential for the whole dashboard API, so accepting it here
 * gives its holder nothing new.
 */

export const CLI_SESSION_TOKEN_PREFIX = "pcli_";
export const CLI_CLIENT_ID = "pangolin-cli";
export const CLI_CLIENT_NAME = "Pangolin CLI";

/**
 * `x-pangolin-read-only: true` limits the request to GET, like an MCP
 * connection with ?readonly=true (`pangolin api --read-only`).
 */
export const CLI_READ_ONLY_HEADER = "x-pangolin-read-only";

export function isCliSessionToken(token: string): boolean {
    return token.startsWith(CLI_SESSION_TOKEN_PREFIX);
}

export async function verifyCliSessionToken(
    token: string,
    req: Request
): Promise<McpOAuthPrincipal | undefined> {
    if (!isCliSessionToken(token)) return undefined;
    const sessionToken = token.slice(CLI_SESSION_TOKEN_PREFIX.length);
    if (!sessionToken) return undefined;
    const { session, user } = await validateSessionToken(sessionToken);
    if (!session || !user) return undefined;
    const readOnlyHeader = req.headers[CLI_READ_ONLY_HEADER];
    return {
        // one per user, so per-caller limits and audit entries don't lump
        // every CLI user together
        grantId: `${CLI_CLIENT_ID}:${user.userId}`,
        clientId: CLI_CLIENT_ID,
        clientName: CLI_CLIENT_NAME,
        userId: user.userId,
        readOnly:
            (Array.isArray(readOnlyHeader)
                ? readOnlyHeader[0]
                : readOnlyHeader
            )?.toLowerCase() === "true",
        serverAdmin: true,
        signIn: { sessionId: session.sessionId }
    };
}

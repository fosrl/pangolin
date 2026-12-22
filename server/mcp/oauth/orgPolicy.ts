import type { Session } from "@server/db";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import type { McpOAuthPrincipal } from "./provider";

/**
 * Whether an org's security policies (required two-factor authentication,
 * maximum session length, password expiry) let an MCP token's user in, the
 * same check the dashboard runs on every org request (verifyOrgAccess).
 *
 * The dashboard assistant runs in the user's dashboard session, so that
 * session is checked as it is. A grant has no session of its own: its max
 * session length counts from when the user signed in to approve it, so an
 * agent loses access to the org when a dashboard session started then would
 * have ended, and has to sign in again.
 */
export async function checkMcpOrgPolicy(
    principal: Pick<McpOAuthPrincipal, "grantId" | "userId" | "signIn">,
    orgId: string
): Promise<{ allowed: boolean; error?: string }> {
    const { signIn } = principal;
    const result =
        "sessionId" in signIn
            ? await checkOrgAccessPolicy({
                  orgId,
                  userId: principal.userId,
                  sessionId: signIn.sessionId
              })
            : await checkOrgAccessPolicy({
                  orgId,
                  userId: principal.userId,
                  session: {
                      sessionId: `mcp-grant:${principal.grantId}`,
                      userId: principal.userId,
                      issuedAt: signIn.signedInAt,
                      expiresAt: 0
                  } as Session
              });
    if (result.allowed) return { allowed: true };
    return {
        allowed: false,
        error:
            result.error ??
            "You do not meet this organization's security requirements."
    };
}

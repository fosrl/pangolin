import { and, desc, eq } from "drizzle-orm";
import { db, mcpOAuthClients, mcpOAuthGrants } from "@server/db";

/** An agent the user allowed to connect, for their profile. */
export type UserMcpGrant = {
    grantId: string;
    /** the name the client registered with (unverified) */
    clientName: string | null;
    readOnly: boolean;
    serverAdmin: boolean;
    /** epoch seconds */
    createdAt: number;
    /** epoch seconds, when the agent last used its access (to the minute) */
    lastUsedAt: number | null;
};

/** The MCP clients a user allowed to connect, newest first. */
export async function listUserMcpGrants(
    userId: string
): Promise<UserMcpGrant[]> {
    return db
        .select({
            grantId: mcpOAuthGrants.grantId,
            clientName: mcpOAuthClients.clientName,
            readOnly: mcpOAuthGrants.readOnly,
            serverAdmin: mcpOAuthGrants.serverAdmin,
            createdAt: mcpOAuthGrants.createdAt,
            lastUsedAt: mcpOAuthGrants.lastUsedAt
        })
        .from(mcpOAuthGrants)
        .innerJoin(
            mcpOAuthClients,
            eq(mcpOAuthGrants.clientId, mcpOAuthClients.clientId)
        )
        .where(eq(mcpOAuthGrants.userId, userId))
        .orderBy(desc(mcpOAuthGrants.createdAt));
}

/**
 * Ends an agent's access: deletes the user's grant with its access and
 * refresh tokens (they cascade), so its next call is refused and it has to
 * sign in again. False when the user has no such grant.
 */
export async function revokeUserMcpGrant(
    userId: string,
    grantId: string
): Promise<boolean> {
    const deleted = await db
        .delete(mcpOAuthGrants)
        .where(
            and(
                eq(mcpOAuthGrants.grantId, grantId),
                eq(mcpOAuthGrants.userId, userId)
            )
        )
        .returning({ grantId: mcpOAuthGrants.grantId });
    return deleted.length > 0;
}

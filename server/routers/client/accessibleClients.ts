import { clients, db, roleClients, userClients } from "@server/db";
import { eq, inArray, or, sql } from "drizzle-orm";
import type { Request } from "express";

/**
 * The clients the caller may see: those given to the user or their roles, or
 * all of the org's for an API key. For a user this can include clients of
 * other orgs, so filter by org as well.
 */
export async function getAccessibleClientIds(
    req: Request,
    orgId: string
): Promise<number[]> {
    const rows = req.user
        ? await db
              .select({
                  clientId: sql<number>`COALESCE(${userClients.clientId}, ${roleClients.clientId})`
              })
              .from(userClients)
              .fullJoin(
                  roleClients,
                  eq(userClients.clientId, roleClients.clientId)
              )
              .where(
                  or(
                      eq(userClients.userId, req.user.userId),
                      inArray(roleClients.roleId, req.userOrgRoleIds!)
                  )
              )
        : await db
              .select({ clientId: clients.clientId })
              .from(clients)
              .where(eq(clients.orgId, orgId));
    return rows.map((row) => row.clientId);
}

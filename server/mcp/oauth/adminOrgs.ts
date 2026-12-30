import { db, roles, userOrgRoles } from "@server/db";
import { and, eq } from "drizzle-orm";

/**
 * The orgs where the user holds a role with isAdmin set. An MCP OAuth token
 * acts as its user in exactly these orgs, checked on every request so losing
 * admin takes effect right away.
 */
export async function listUserAdminOrgIds(userId: string): Promise<string[]> {
    const rows = await db
        .selectDistinct({ orgId: userOrgRoles.orgId })
        .from(userOrgRoles)
        .innerJoin(roles, eq(userOrgRoles.roleId, roles.roleId))
        .where(and(eq(userOrgRoles.userId, userId), eq(roles.isAdmin, true)));
    return rows.map((r) => r.orgId).sort();
}

export async function isUserOrgAdmin(
    userId: string,
    orgId: string
): Promise<boolean> {
    const [row] = await db
        .select({ roleId: roles.roleId })
        .from(userOrgRoles)
        .innerJoin(roles, eq(userOrgRoles.roleId, roles.roleId))
        .where(
            and(
                eq(userOrgRoles.userId, userId),
                eq(userOrgRoles.orgId, orgId),
                eq(roles.orgId, orgId),
                eq(roles.isAdmin, true)
            )
        )
        .limit(1);
    return !!row;
}

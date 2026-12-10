import { db, roles, userOrgRoles, type Transaction } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import type {
    CurrentRoleRow,
    RoleRowChanges
} from "@server/lib/userOrgRoleSources";

/**
 * Get all role IDs a user has in an organization.
 * Returns empty array if the user has no roles in the org (callers must treat as no access).
 */
export async function getUserOrgRoleIds(
    userId: string,
    orgId: string
): Promise<number[]> {
    const rows = await db
        .select({ roleId: userOrgRoles.roleId })
        .from(userOrgRoles)
        .where(
            and(eq(userOrgRoles.userId, userId), eq(userOrgRoles.orgId, orgId))
        );
    return rows.map((r) => r.roleId);
}

export async function getUserOrgRoles(
    userId: string,
    orgId: string
): Promise<{ roleId: number; roleName: string }[]> {
    const rows = await db
        .select({ roleId: userOrgRoles.roleId, roleName: roles.name })
        .from(userOrgRoles)
        .innerJoin(roles, eq(userOrgRoles.roleId, roles.roleId))
        .where(
            and(eq(userOrgRoles.userId, userId), eq(userOrgRoles.orgId, orgId))
        );
    return rows;
}

/** The user's role rows in the org, with where each came from. */
export async function getUserOrgRoleRows(
    userId: string,
    orgId: string,
    trx: Transaction | typeof db = db
): Promise<CurrentRoleRow[]> {
    return trx
        .select({
            roleId: userOrgRoles.roleId,
            manuallyAssigned: userOrgRoles.manuallyAssigned
        })
        .from(userOrgRoles)
        .where(
            and(eq(userOrgRoles.userId, userId), eq(userOrgRoles.orgId, orgId))
        );
}

/** Writes a plan from `planSyncedRoles` / `planAdminRoleEdit`. */
export async function applyRoleRowChanges(
    trx: Transaction | typeof db,
    userId: string,
    orgId: string,
    changes: RoleRowChanges
) {
    const forUser = and(
        eq(userOrgRoles.userId, userId),
        eq(userOrgRoles.orgId, orgId)
    );
    if (changes.deleteRoleIds.length > 0) {
        await trx
            .delete(userOrgRoles)
            .where(
                and(
                    forUser,
                    inArray(userOrgRoles.roleId, changes.deleteRoleIds)
                )
            );
    }
    if (changes.markSyncedRoleIds.length > 0) {
        await trx
            .update(userOrgRoles)
            .set({ manuallyAssigned: false })
            .where(
                and(
                    forUser,
                    inArray(userOrgRoles.roleId, changes.markSyncedRoleIds)
                )
            );
    }
    if (changes.insertRoleIds.length > 0) {
        await trx.insert(userOrgRoles).values(
            changes.insertRoleIds.map((roleId) => ({
                userId,
                orgId,
                roleId,
                manuallyAssigned: changes.insertAsManual
            }))
        );
    }
}

/** Whether a plan changes which roles the user has. */
export function changesRoles(changes: RoleRowChanges): boolean {
    return changes.deleteRoleIds.length > 0 || changes.insertRoleIds.length > 0;
}

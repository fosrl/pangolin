import { clients, db, roles, userOrgs } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";

type MemberIds = {
    roleIds?: number[];
    userIds?: string[];
    clientIds?: number[];
};

/**
 * Whether every given role, user and client belongs to the org. IDs from a
 * request body must pass this before they are stored on one of the org's
 * objects: listing that object's roles, users or clients returns their names
 * and emails.
 */
export async function areAllInOrg(
    orgId: string,
    { roleIds = [], userIds = [], clientIds = [] }: MemberIds
): Promise<boolean> {
    const uniqueRoleIds = [...new Set(roleIds)];
    const uniqueUserIds = [...new Set(userIds)];
    const uniqueClientIds = [...new Set(clientIds)];

    const [foundRoles, foundUsers, foundClients] = await Promise.all([
        uniqueRoleIds.length
            ? db
                  .select({ id: roles.roleId })
                  .from(roles)
                  .where(
                      and(
                          eq(roles.orgId, orgId),
                          inArray(roles.roleId, uniqueRoleIds)
                      )
                  )
            : [],
        uniqueUserIds.length
            ? db
                  .select({ id: userOrgs.userId })
                  .from(userOrgs)
                  .where(
                      and(
                          eq(userOrgs.orgId, orgId),
                          inArray(userOrgs.userId, uniqueUserIds)
                      )
                  )
            : [],
        uniqueClientIds.length
            ? db
                  .select({ id: clients.clientId })
                  .from(clients)
                  .where(
                      and(
                          eq(clients.orgId, orgId),
                          inArray(clients.clientId, uniqueClientIds)
                      )
                  )
            : []
    ]);

    return (
        foundRoles.length === uniqueRoleIds.length &&
        foundUsers.length === uniqueUserIds.length &&
        foundClients.length === uniqueClientIds.length
    );
}

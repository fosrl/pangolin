// Who manages a member's roles, and which role rows a change writes. Every
// `userOrgRoles` row records whether an admin added it (`manuallyAssigned`) or
// the identity provider did. No DB access, so it can be unit tested.
//
// - "idp": the IdP owns membership and roles. Sync replaces every role, admins
//   can't change them.
// - "idpWithManual": the IdP owns membership and the synced roles. Admins can
//   add roles on top; sync keeps those, admins can't remove synced ones.
// - "manual": sync doesn't touch the membership. Admins change anything.

export type RoleManagement = "idp" | "idpWithManual" | "manual";

export const roleManagementValues = [
    "idp",
    "idpWithManual",
    "manual"
] as const satisfies readonly RoleManagement[];

export function getRoleManagement(membership: {
    autoManaged: boolean | null;
    allowManualRoles: boolean | null;
}): RoleManagement {
    if (membership.autoManaged !== true) return "manual";
    return membership.allowManualRoles === true ? "idpWithManual" : "idp";
}

export function roleManagementColumns(mode: RoleManagement): {
    autoManaged: boolean;
    allowManualRoles: boolean;
} {
    return {
        autoManaged: mode !== "manual",
        allowManualRoles: mode === "idpWithManual"
    };
}

export type CurrentRoleRow = {
    roleId: number;
    manuallyAssigned: boolean | null;
};

export type RoleRowChanges = {
    /** Rows to delete. */
    deleteRoleIds: number[];
    /** Rows to insert, with `manuallyAssigned` set to `insertAsManual`. */
    insertRoleIds: number[];
    insertAsManual: boolean;
    /** Existing rows that become synced (the IdP now owns them). */
    markSyncedRoleIds: number[];
    /** Every role the member has afterwards. */
    resultRoleIds: number[];
};

function isManual(row: CurrentRoleRow) {
    return row.manuallyAssigned === true;
}

function result(
    current: CurrentRoleRow[],
    changes: Omit<RoleRowChanges, "resultRoleIds">
): RoleRowChanges {
    const deleted = new Set(changes.deleteRoleIds);
    return {
        ...changes,
        resultRoleIds: [
            ...current.map((r) => r.roleId).filter((id) => !deleted.has(id)),
            ...changes.insertRoleIds
        ]
    };
}

/**
 * The rows sync writes for an auto-managed member. With `keepManual` the
 * admin's roles stay; without it the member ends up with exactly the IdP's
 * roles, all synced.
 */
export function planSyncedRoles(
    current: CurrentRoleRow[],
    desiredRoleIds: number[],
    keepManual: boolean
): RoleRowChanges {
    const desired = new Set(desiredRoleIds);
    const currentIds = new Set(current.map((r) => r.roleId));

    return result(current, {
        deleteRoleIds: current
            .filter((r) => !desired.has(r.roleId))
            .filter((r) => !(keepManual && isManual(r)))
            .map((r) => r.roleId),
        insertRoleIds: [...desired].filter((id) => !currentIds.has(id)),
        insertAsManual: false,
        // a manual role the IdP also grants stays manual when manual roles
        // are kept, so it survives the IdP dropping it later
        markSyncedRoleIds: keepManual
            ? []
            : current
                  .filter((r) => isManual(r) && desired.has(r.roleId))
                  .map((r) => r.roleId)
    });
}

export type AdminRoleEditError =
    /** "idp": roles can't be changed by an admin. */
    | { error: "managedByIdp" }
    /** "idpWithManual": the edit drops roles the IdP assigned. */
    | { error: "removesSyncedRoles"; roleIds: number[] };

/**
 * The rows an admin's edit writes when it sets the member's roles to
 * `requestedRoleIds`. New rows are manual; rows that stay keep their source.
 */
export function planAdminRoleEdit(
    current: CurrentRoleRow[],
    requestedRoleIds: number[],
    mode: RoleManagement
): RoleRowChanges | AdminRoleEditError {
    const requested = new Set(requestedRoleIds);
    const currentIds = new Set(current.map((r) => r.roleId));
    const removed = current.filter((r) => !requested.has(r.roleId));
    const added = [...requested].filter((id) => !currentIds.has(id));

    if (mode === "idp" && (removed.length > 0 || added.length > 0)) {
        return { error: "managedByIdp" };
    }
    if (mode === "idpWithManual") {
        const removedSynced = removed.filter((r) => !isManual(r));
        if (removedSynced.length > 0) {
            return {
                error: "removesSyncedRoles",
                roleIds: removedSynced.map((r) => r.roleId)
            };
        }
    }

    return result(current, {
        deleteRoleIds: removed.map((r) => r.roleId),
        insertRoleIds: added,
        insertAsManual: true,
        markSyncedRoleIds: []
    });
}

export function isAdminRoleEditError(
    plan: RoleRowChanges | AdminRoleEditError
): plan is AdminRoleEditError {
    return "error" in plan;
}

export function adminRoleEditErrorMessage(error: AdminRoleEditError): string {
    switch (error.error) {
        case "managedByIdp":
            return "The identity provider manages this user's roles. Allow manual role additions for this user, or stop the identity provider from managing them, to change roles.";
        case "removesSyncedRoles":
            return "Roles assigned by the identity provider can't be removed while it manages this user. Change them in the identity provider, or stop it from managing this user.";
    }
}

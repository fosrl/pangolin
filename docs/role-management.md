# Role management for IdP users

A user from an identity provider has a **role management** setting per org
membership. It decides whether IdP login and directory sync, an admin, or both
control their membership and roles. User docs:
`/manage/identity-providers/role-management` on the docs site.

The rules live in one pure module, `server/lib/userOrgRoleSources.ts` (tested
in `userOrgRoleSources.test.ts`). Every path that changes a user's roles goes
through it. Don't write `userOrgRoles` rows by hand: you'll lose where each
role came from.

## The data

| Column | Meaning |
| --- | --- |
| `userOrgs.autoManaged` | The IdP manages this membership (login and sync can change and remove it). |
| `userOrgs.allowManualRoles` | With `autoManaged`: admins can add roles that sync keeps. Meaningless without it, and cleared when `autoManaged` is turned off. |
| `userOrgRoles.manuallyAssigned` | Who added this role: an admin or person (`true`) or the IdP (`false`). |

`getRoleManagement(userOrg)` turns the two `userOrgs` columns into the
setting, and `roleManagementColumns(mode)` turns it back:

| Mode | `autoManaged` | `allowManualRoles` | Sync | Admin edits |
| --- | --- | --- | --- | --- |
| `idp` | `true` | `false` | Sets exactly the mapped roles | Rejected (`managedByIdp`) |
| `idpWithManual` | `true` | `true` | Replaces only `manuallyAssigned = false` rows | Can add roles and remove manual ones. Removing a synced role is rejected (`removesSyncedRoles`) |
| `manual` | `false` | `false` | Never touches the membership | Anything |

`manuallyAssigned` is recorded in every mode, so switching modes never loses
track of who added what.

## Who sets `manuallyAssigned`

- `assignUserToOrg` sets it from the membership: `true` unless the membership
  is `autoManaged`. Invites, `createOrgUser` and org creation get manual roles.
  Sync and JIT login get synced roles.
- Admin role edits (`planAdminRoleEdit`) insert new rows as manual. Rows that
  stay keep their flag.
- Sync (`planSyncedRoles`) inserts new rows as synced. In `idp` mode it also
  flips manual rows the IdP now grants to synced, so the member ends up with
  only IdP roles. In `idpWithManual` mode a manual row the IdP also grants
  stays manual, so it survives the IdP dropping it later.

## Where it's used

| Path | Code | Function |
| --- | --- | --- |
| Admin sets roles | `setUserOrgRoles`, `addUserRole`, `removeUserRole`, `addUserRoleLegacy` | `planAdminRoleEdit` + `applyRoleRowChanges` |
| IdP login | `validateOidcCallback` (via `planMembershipChanges`, which sets `keepManualRoles`) | `planSyncedRoles` + `applyRoleRowChanges` |
| Directory sync | `syncWorkflow` (`updateRoles` entries carry `keepManualRoles`) | `planSyncedRoles` + `applyRoleRowChanges` |
| Previews | `syncSummary` (kept manual roles are included in `roles`), `previewIdpLogin` (`keptManualRoleNames`) | read only |
| Change the setting | `updateOrgUser` (`autoManaged`, `allowManualRoles`) | `roleManagementColumns` |

`applyRoleRowChanges` and `getUserOrgRoleRows` are in
`server/lib/userOrgRoles.ts`. After any role change, make the device follow-up
calls in `docs/client-device-sync.md`. `changesRoles(plan)` tells you whether
anything changed.

## Rules

- **Manual roles never keep a user in an org.** Removal (sync with deletions
  on, or a login whose mappings no longer place the user) removes the whole
  membership, manual roles included. Only the IdP's roles count when deciding
  whether a user still belongs.
- **Admins can add on top of the IdP, never take away from it.** There's no
  "exclude this synced role" state. To remove access the IdP grants, change it
  in the IdP, or switch the user to `manual`.
- **Switching `idpWithManual` → `idp` doesn't delete manual roles right away.**
  The next sync or login removes them, so the user is never left with zero
  roles.
- **`idpWithManual` needs `tierMatrix.fullRbac`** (several roles per user).
  `updateOrgUser` rejects turning it on without that, and the UI hides the
  option.
- **Without `fullRbac`, the IdP assigns one role per user.** See
  [One role per user without `fullRbac`](#one-role-per-user-without-fullrbac).
- **The org owner** is skipped by directory sync, whatever the setting.

## One role per user without `fullRbac`

More than one role per user is a paid feature (`tierMatrix.fullRbac`). IdP
login (JIT auto-provisioning) and directory sync enforce it the same way: the
role mapping expression can return any number of role names, but an org
without `fullRbac` gets only the **first** one.

In practice this only affects **Community Edition**, where global IdPs can
still auto-provision users. `autoProvisioning` and `idpAPIIntegration` are
in `tier1`, `tier3` and `enterprise`, and all of those include `fullRbac`. So
on Cloud and Enterprise, an org that can use JIT or directory sync also has
multiple roles. The cap still matters for downgraded orgs and if the tier
matrix changes, so don't remove it.

- **Where:** `resolveOrgMembership` (`server/lib/idp/resolveOrgMembership.ts`)
  cuts the expression's role names to one when `supportsMultiRole` is false.
  It does this before looking up roles, so `createMissingRoles` also creates
  at most that one role.
- **Who passes `supportsMultiRole`:** `evaluateIdpLogin` (login, and the login
  preview through `previewIdpLogin`) and `syncWorkflow` (directory sync). Both
  read it from `isLicensedOrSubscribed(orgId, tierMatrix.fullRbac)` for each
  org. A new path that resolves IdP roles must pass it the same way. Don't
  hard-code `true`.
- **Which role wins:** the first name in the order the expression returns
  them. That follows the IdP's claim order, which may not be stable, so write
  the mapping to return the intended role first (or only one role) on plans
  without `fullRbac`. The other names are dropped without an error.
- **The UI matches:** `RoleMappingConfigFields` checks `fullRbac` to show
  whether the mapping can assign several roles. Invites and `createOrgUser`
  reject more than one role without it.
- **Downgrades:** the check on `idpWithManual` only runs when a user is
  switched into it. If an org turned it on while paid and later lost
  `fullRbac`, `keepManualRoles` is still true for those users. Sync keeps
  their manual roles and adds the one IdP role, so they can still have
  several roles.

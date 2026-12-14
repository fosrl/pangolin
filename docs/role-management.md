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
- **The org owner** is skipped by directory sync, whatever the setting.

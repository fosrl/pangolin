# Keeping devices in sync with access changes

Users and machines connect through **clients**. A client is a device (an
**olm**) joined to an org. What a client can reach is enforced outside the
database:

- each site's agent (**newt**) holds the client's peer and the resources it may
  reach
- the newt also holds the client's **identity** (username, email, name, role
  names), which it forwards to HTTP resources as `Remote-*` headers
- the olm holds the client's **DNS blocklist**, which comes from its roles

Changing a row in the database doesn't change any of that. Every action that
changes access, roles, identity or membership has to tell the devices. If it
doesn't, a user keeps access they lost, misses access they gained, or sends
stale headers until something else triggers a rebuild.

## The follow-up helpers

| Helper | What it does | Use it when |
| --- | --- | --- |
| `calculateUserClientsForOrgs(userId)` | Makes the user's clients match their memberships. It creates a client for each of the user's olms in every org they belong to, deletes clients in orgs they left, and rebuilds the clients it created or deleted. It **skips clients that already exist**. | The user joins or leaves an org, or gets a new olm. |
| `rebuildClientAssociationsFromClient(client)` | Recomputes everything one client should reach from its current permissions (its user's roles and grants, its own roles, direct grants). It diffs that against what the sites have, adds and removes peers and resources on the newts, and pushes the identity to sites where it reaches HTTP resources. It also cleans up after a client that was deleted. | The permissions behind an **existing** client changed: its user's roles in that org, or its own roles. |
| `rebuildClientAssociationsFromSiteResource(siteResource)` | The same, starting from a private resource: recomputes which clients can reach it. | A private resource's roles, users, clients or targets changed. |
| `pushBlocklistForUser(orgId, userId)` | Sends new DNS blocklists to the user's devices in that org. | The user's roles in the org changed. |
| `pushBlocklistForRoles(orgId, roleIds)` | Sends new blocklists to every device whose user or client holds the roles. | A role's blocklist settings changed, or members moved to another role. |
| `pushBlocklistForClient(clientId)` | Sends a new blocklist to one machine client's device. | A machine client's roles changed. |
| `pushClientIdentitiesForUser(userId)` | Re-sends the identity of all the user's clients to their sites. Access doesn't change. | The user's username, email or name changed. |
| `pushClientIdentitiesForRole(roleId, orgId)` | Re-sends the identity of every client holding the role. | A role was renamed: role names are part of the identity. |
| `detachUsers` / `detachIdpUsers` + `cleanUpDeletedUserClients` (`server/lib/userDeletion.ts`) | Before a user or IdP is deleted: removes the users from every org the normal way. After commit: terminates their devices and removes their clients from the sites. | Deleting users, or an IdP with its users. |

`rebuildClientAssociationsFromClient` already re-sends the identity. After a
role change you don't need `pushClientIdentitiesForUser` as well.

### Public resource access cached by verifySession

Badger's `verifySession` keeps what it reads (the resource, its rules,
sessions, a user's access) in each process for up to 30s
(`server/lib/verifySessionCache.ts`). A change drops those entries on every
node through Redis, so it applies at once:

- every successful write through the dashboard or integration API drops the
  org it was made in (`invalidateVerifySessionCacheOnWrite`)
- deleting sessions drops them (`server/auth/sessions/`)
- `calculateUserClientsForOrgs`, `pushBlocklistForUser` and
  `pushClientIdentitiesForUser` drop the user's entries, which covers IdP
  login, directory sync and rekey
- `applyBlueprint` drops the org

A new path that changes a public resource or who can reach it without going
through the API (a job, a provider, a websocket message) must call
`invalidateVerifySessionCache` with what it changed, after commit. Otherwise
the change takes up to 30s to apply.

## What triggers what

These are the reference implementations. Any other path that makes the same
change must make the same calls.

| Action | Where | Follow-up |
| --- | --- | --- |
| Add a user to an org | `createOrgUser`, `acceptInvite`, `createOrg` | `calculateUserClientsForOrgs` |
| Remove a user from an org | `removeUserOrg`, `unassociateOrgIdp` | `calculateUserClientsForOrgs` |
| Change a user's roles in an org | `addUserRole`, `removeUserRole`, `setUserOrgRoles`, `addUserRoleLegacy` | rebuild the user's clients **in that org** + `pushBlocklistForUser` |
| Create a role | `createRole` | nothing: it has no members yet |
| Rename a role | `updateRole` | `pushClientIdentitiesForRole` |
| Change a role's DNS blocklist | `roleDnsBlocking`, `dnsBlockList` | `pushBlocklistForRoles` |
| Delete a role (members move to a replacement role) | `deleteRole` | rebuild the affected clients + `pushBlocklistForRoles` for the replacement role + `pushBlocklistForClient` for the machine clients |
| Change a machine client's roles | `addClientRole`, `removeClientRole`, `setClientRoles` | rebuild the client + `pushBlocklistForClient` |
| Create or delete a client or olm | `createClient`, `createUserClient`, `deleteClient`, `createUserOlm`, `deleteUserOlm` | rebuild the client, or `calculateUserClientsForOrgs` for a new user olm |
| Change who can reach a private resource | `siteResource` role, user and client routes | `rebuildClientAssociationsFromSiteResource` |
| Change a user's username, email or name | IdP login, directory sync, rekey | `pushClientIdentitiesForUser` |
| Delete a user | `adminRemoveUser`, `deleteMyAccount` | `detachUsers` in the transaction, `cleanUpDeletedUserClients` after commit |
| Delete an IdP | `deleteIdp`, `deleteOrgIdp` | `detachIdpUsers` in the transaction, `cleanUpDeletedUserClients` after commit |

### IdP paths make the same changes

The OIDC login (`validateOidcCallback`), directory sync (`syncWorkflow`) and
rekey (`rekey`) change memberships, roles and profiles without going through
the CRUD routes. They must make the same follow-up calls as the rows above:

- added to or removed from an org → `calculateUserClientsForOrgs`
- roles rewritten in an org → rebuild the user's clients in that org +
  `pushBlocklistForUser`. Which roles sync may replace depends on the
  user's role management (`docs/role-management.md`)
- username, email or name updated → `pushClientIdentitiesForUser`

Directory sync runs on a schedule and plans every existing user and member as
an update on every run. It compares with the current data first and only
writes and refreshes users whose profile or roles actually changed. Otherwise
every sync would rebuild every device in the org.

When you add a new way to change any of these (a new route, a new provider, a
blueprint, a bulk action), find the matching row above and call the same
helpers.

## Rules

- **Call the helpers after the transaction commits**, in the background, and
  log errors without failing the request. They read committed state and talk to
  devices over the network. A rollback can't undo a message already sent.
- **Pick the helper that matches the change.** `calculateUserClientsForOrgs`
  doesn't refresh existing clients, so it isn't enough after a role change.
  Rebuilding every client in an org is too broad when one user changed.
- **Never delete a user row on its own.** The cascade removes memberships,
  clients and olms in the database, but skips `removeUserFromOrg` (grants,
  access tokens, user usage), device termination and site cleanup. Use
  `server/lib/userDeletion.ts`.
- **Add and remove members only through `assignUserToOrg` / `removeUserFromOrg`**
  (`server/lib/userOrg.ts`). They keep billing correct (below).

## User usage (billing, SaaS only)

User usage is the number of **distinct users across a billing domain**: the
billing org plus every org whose `billingOrgId` points to it. It's stored on
the billing org.

- `assignUserToOrg` and `removeUserFromOrg` recount the domain inside the
  caller's transaction (`server/lib/billing/userUsage.ts`). Don't add or
  subtract 1, and don't write per-org counts: a user in two orgs of the same
  domain counts once.
- An add that takes the domain over its user limit throws
  `UserLimitExceededError` inside the transaction, so the whole change rolls
  back and nothing is left half applied. Do memberships, role changes, created
  roles and new users in the **same transaction** as the add, so they roll back
  with it.
- Removals and role changes are never blocked, even for a domain already over
  its limit.
- Directory sync doesn't fail on the limit. It applies removals first, so the
  seats they free count, then fills the remaining seats in directory order. It
  checks each add with `hasUserSeat` and skips users who don't fit. A skipped
  user is reported with the `userLimitReached` reason and counted in
  `membershipsSkippedUserLimit`, and a later sync adds them once there's room.
  The rest of the sync (removals, role and profile changes, other adds) is
  still applied. Without this, one user over the limit would block
  deprovisioning for the whole org.

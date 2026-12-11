/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import {
    clients,
    db,
    idp,
    idpOidcConfig,
    idpOrg,
    orgs,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";

import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { durationToMs } from "@app/lib/durationToMs";
import { generateId } from "@server/auth/sessions/app";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { calculateUserClientsForOrgs } from "@server/lib/calculateUserClientsForOrgs";
import { pushClientIdentitiesForUser } from "@server/lib/clientIdentities";
import { pushBlocklistForUser } from "@server/lib/dnsBlocklist";
import { rebuildClientAssociationsFromClient } from "@server/lib/rebuildClientAssociations";
import {
    createRoles,
    resolveOrgMembership
} from "@server/lib/idp/resolveOrgMembership";
import { isOrgIdentityProviderMode } from "@server/lib/idp/idpExistsForOrg";
import { assignUserToOrg, removeUserFromOrg } from "@server/lib/userOrg";
import { hasUserSeat } from "@server/lib/billing/userUsage";
import logger from "@server/logger";
import { UserType } from "@server/types/UserTypes";
import { and, eq, inArray, sql, type InferInsertModel } from "drizzle-orm";
import jmespath from "jmespath";
import { getIDPAPIProvider } from "./providers";
import { countSyncEntries } from "./syncSummary";
import {
    API_INTEGRATION_VARIANTS,
    usesLegacyIdentifier
} from "@app/lib/idpApiConfig";
import type {
    IDPAPIProvider,
    IDPDirectoryFetchResult,
    IDPDirectoryUser
} from "./types";

type InsertUser = InferInsertModel<typeof users>;
type UpdateUser = Pick<InsertUser, "username" | "email" | "name" | "userId">;

/** `id` is `null` for a role that doesn't exist yet ("create missing roles"), it's created when the plan is applied. */
type SyncedRole = { id: number | null; name: string };

/** What happens to one user: their Pangolin profile and their membership in `orgId` are decided separately. */
export type UserSyncEntry = {
    /** `null` when the user is in Pangolin but gone from the directory. */
    directoryUser: IDPDirectoryUser | null;
    /**
     * The claims built from the directory user (`provider.toClaims`), what the
     * mappings ran on. Only for directory users; shown by the sync preview.
     */
    claims?: object;
    user:
        | { operation: "create"; data: InsertUser }
        | { operation: "update"; data: UpdateUser }
        | { operation: "unchanged"; userId: string }
        /** New directory user not provisioned in Pangolin. */
        | { operation: "skip" };

    membership:
        | { operation: "add" | "updateRoles"; roles: SyncedRole[] }
        /** Removed from the org, the user itself is not deleted. */
        | { operation: "remove" }
        | {
              operation: "unchanged";
              reason:
                  | "noMatchingRoles"
                  | "manualMembership"
                  | "owner"
                  | "noMatchingUserIdentifier"
                  /** `directorySyncDeletions` is off. */
                  | "deletionsDisabled"
                  /**
                   * Set when the sync is applied: adding the user would take
                   * the billing domain over its user limit. Added by a later
                   * sync once there's room.
                   */
                  | "userLimitReached";
          };
};

// the planned changes for one idpOrg, computed first and
// applied in a single transaction at the end
export type IdpOrgSyncPlan = {
    idpId: number;
    orgId: string;
    entries: UserSyncEntry[];
    /** Directory users the provider couldn't read (`IDPDirectoryFetchResult.failedUserCount`). */
    failedUserCount: number;
};

let directorySyncInterval: NodeJS.Timeout | null = null;
// the interval doesn't wait for the previous run, a slow directory could make runs pile up
let directorySyncRunning = false;
const DIRECTORY_SYNC_RUN_INTERVAL = durationToMs(5, "minutes");

export function startIdpDirectorySyncScheduler() {
    if (directorySyncInterval) {
        return;
    }

    directorySyncInterval = setInterval(async () => {
        if (directorySyncRunning) {
            logger.debug(
                "Directory sync: previous run still in progress, skipping"
            );
            return;
        }

        directorySyncRunning = true;
        try {
            await runIdpDirectorySync();
        } catch (error) {
            logger.error("Directory sync: run failed", { error });
        } finally {
            directorySyncRunning = false;
        }
    }, DIRECTORY_SYNC_RUN_INTERVAL);
}

export type IdpOrgSyncResult = {
    idpId: number;
    orgId: string;
} & (
    | { status: "synced"; plan: IdpOrgSyncPlan }
    | {
          status: "skipped";
          reason:
              /** The org isn't entitled to the IdP API integration. */
              | "notEntitled"
              /** No sync role mapping for the org (nor an IdP default): nobody is provisioned, nobody is removed. */
              | "noRoleMapping"
              /** A pre-1.28 IdP still identified by email: it must be migrated first (see `syncBlockedByLegacyIdentifier`). */
              | "legacyIdentifier";
      }
    | { status: "failed"; error: string }
);

/** The mappings sync runs for one org. */
type SyncTarget = {
    orgId: string;
    /** `null` for org IdPs: they belong to one org, so no org mapping runs. */
    orgMapping: string | null;
    roleMapping: string | null;
    createMissingRoles: boolean;
    directorySyncDeletions: boolean;
};

type IdpToSync = {
    idp: typeof idp.$inferSelect;
    idpOidcConfig: typeof idpOidcConfig.$inferSelect;
};

/**
 * Syncs every (IdP, org) pair with sync on, one after another. A failure is
 * logged and the next pair still runs.
 *
 * - `idpId` / `orgId`: only sync that IdP / org ("Sync now").
 * - `dryRun`: compute the plans without writing anything. A dry run also covers
 *   IdPs whose sync is off (the API integration must be on), to preview it.
 * - `draft`: dry run only, previews unsaved settings. `idp` replaces the saved
 *   rows of `idpId` (see `applyIdpDraft`), `policy` is applied over the saved
 *   policy of `orgId` (org IdPs).
 */
export async function runIdpDirectorySync({
    dryRun = false,
    idpId,
    orgId,
    draft
}: {
    dryRun?: boolean;
    idpId?: number;
    orgId?: string;
    draft?: {
        idp: IdpToSync;
        policy?: Partial<typeof idpOrg.$inferSelect>;
    };
} = {}): Promise<IdpOrgSyncResult[]> {
    if (draft && (!dryRun || draft.idp.idp.idpId !== idpId)) {
        throw new Error(
            "Directory sync: a draft can only be previewed (dry run of its own IdP)"
        );
    }

    const idpsToSync = draft
        ? [draft.idp]
        : await db
              .select()
              .from(idp)
              .innerJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId))
              .where(
                  and(
                      inArray(idpOidcConfig.variant, [
                          ...API_INTEGRATION_VARIANTS
                      ]),
                      eq(idp.apiIntegrationEnabled, true),
                      dryRun ? undefined : eq(idp.directorySyncEnabled, true),
                      idpId === undefined ? undefined : eq(idp.idpId, idpId)
                  )
              );

    const results: IdpOrgSyncResult[] = [];
    // stored right away, so the dashboard sees it even if a later org crashes the run
    const addResult = async (result: IdpOrgSyncResult) => {
        results.push(result);
        if (!dryRun) {
            await recordSyncResult(result);
        }
    };
    for (const data of idpsToSync) {
        const provider = getIDPAPIProvider(data);
        if (!provider) {
            continue;
        }

        // fetched once per IdP, on the first org that needs it, and reused for the others
        let directory: Promise<IDPDirectoryFetchResult> | null = null;

        const legacyIdentifier = usesLegacyIdentifier(
            data.idpOidcConfig.variant,
            data.idpOidcConfig.identifierPath
        );
        if (legacyIdentifier) {
            logger.debug(
                `Directory sync: skipping IdP ${data.idp.idpId}, it still identifies users by email and must be migrated first`
            );
        }

        for (const target of await getSyncTargets(data, orgId, draft?.policy)) {
            const base = { idpId: data.idp.idpId, orgId: target.orgId };
            if (legacyIdentifier) {
                await addResult({
                    ...base,
                    status: "skipped",
                    reason: "legacyIdentifier"
                });
                continue;
            }
            try {
                if (!target.roleMapping) {
                    await addResult({
                        ...base,
                        status: "skipped",
                        reason: "noRoleMapping"
                    });
                    continue;
                }

                // no data change on downgrade, the org is just skipped
                const isEntitled = await isLicensedOrSubscribed(
                    target.orgId,
                    tierMatrix.idpAPIIntegration
                );
                if (!isEntitled) {
                    logger.debug(
                        `Directory sync: skipping IdP ${base.idpId}, org ${base.orgId} is not entitled to the IdP API integration`
                    );
                    await addResult({
                        ...base,
                        status: "skipped",
                        reason: "notEntitled"
                    });
                    continue;
                }

                // a failed fetch rejects for every org of this IdP, nothing is written
                directory ??= provider.fetchAllDirectoryUsers();
                const plan = await syncIdpOrg(
                    provider,
                    await directory,
                    target,
                    dryRun
                );
                await addResult({ ...base, status: "synced", plan });
            } catch (error) {
                logger.error(
                    `Directory sync: failed for IdP ${base.idpId}, org ${base.orgId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
                await addResult({
                    ...base,
                    status: "failed",
                    error:
                        error instanceof Error ? error.message : String(error)
                });
            }
        }
    }

    return results;
}

// long provider errors (e.g. a whole response body) are cut to this
const MAX_SYNC_ERROR_LENGTH = 2000;

function successOutcome(plan: IdpOrgSyncPlan) {
    const counts = countSyncEntries(plan);
    return {
        lastSyncStatus: "success",
        lastSyncError: null,
        lastSyncUsersSkipped: counts.membershipsSkippedUserLimit,
        lastSyncUsersUnreadable: counts.usersUnreadable,
        lastSyncUsersUnidentified: counts.usersUnidentified
    };
}

/**
 * Stores the outcome of an applied sync on the org's `idpOrg` row, where the
 * dashboard reads it. Orgs a global IdP syncs into without a policy row have
 * nowhere to store it and are left out. Never throws: the sync already ran.
 */
async function recordSyncResult(result: IdpOrgSyncResult): Promise<void> {
    const outcome =
        result.status === "synced"
            ? successOutcome(result.plan)
            : result.status === "failed"
              ? {
                    lastSyncStatus: "failed",
                    lastSyncError: result.error.slice(0, MAX_SYNC_ERROR_LENGTH),
                    lastSyncUsersSkipped: null,
                    lastSyncUsersUnreadable: null,
                    lastSyncUsersUnidentified: null
                }
              : {
                    lastSyncStatus: result.reason,
                    lastSyncError: null,
                    lastSyncUsersSkipped: null,
                    lastSyncUsersUnreadable: null,
                    lastSyncUsersUnidentified: null
                };

    try {
        await db
            .update(idpOrg)
            .set({ lastSyncAttemptedAt: Date.now(), ...outcome })
            .where(
                and(
                    eq(idpOrg.idpId, result.idpId),
                    eq(idpOrg.orgId, result.orgId)
                )
            );
    } catch (error) {
        logger.error(
            `Directory sync: could not store the result for IdP ${result.idpId}, org ${result.orgId}`,
            { error }
        );
    }
}

/** While linked, sync uses the JIT mappings. */
function effectiveSyncMappings(idp: {
    linked: boolean;
    roleMapping: string | null;
    orgMapping: string | null;
    createMissingRoles: boolean;
    syncRoleMapping: string | null;
    syncOrgMapping: string | null;
    syncCreateMissingRoles: boolean;
}) {
    return idp.linked
        ? {
              roleMapping: idp.roleMapping,
              orgMapping: idp.orgMapping,
              createMissingRoles: idp.createMissingRoles
          }
        : {
              roleMapping: idp.syncRoleMapping,
              orgMapping: idp.syncOrgMapping,
              createMissingRoles: idp.syncCreateMissingRoles
          };
}

/**
 * The orgs to sync an IdP into, with their mappings.
 * - Org IdP mode: the IdP's `idpOrg` rows, with the org policy's mappings.
 * - Global IdPs: same as login, every org, with the org policy's mappings or
 *   else the IdP defaults, field by field.
 */
async function getSyncTargets(
    data: IdpToSync,
    orgId: string | undefined,
    /** Unsaved policy fields of `orgId` (org IdPs, sync preview). */
    policyDraft?: Partial<typeof idpOrg.$inferSelect>
): Promise<SyncTarget[]> {
    const idpId = data.idp.idpId;

    if (isOrgIdentityProviderMode()) {
        const policies = await db
            .select()
            .from(idpOrg)
            .where(
                and(
                    eq(idpOrg.idpId, idpId),
                    orgId === undefined ? undefined : eq(idpOrg.orgId, orgId)
                )
            );
        return policies.map((saved) => {
            const policy =
                policyDraft && saved.orgId === orgId
                    ? { ...saved, ...policyDraft }
                    : saved;
            const mappings = effectiveSyncMappings({
                ...policy,
                linked: policy.mappingsLinked
            });
            return {
                orgId: policy.orgId,
                orgMapping: mappings.orgMapping,
                roleMapping: mappings.roleMapping,
                createMissingRoles: mappings.createMissingRoles,
                directorySyncDeletions: policy.directorySyncDeletions
            };
        });
    }

    const defaults = effectiveSyncMappings({
        linked: data.idp.defaultMappingsLinked,
        roleMapping: data.idp.defaultRoleMapping,
        orgMapping: data.idp.defaultOrgMapping,
        createMissingRoles: data.idp.defaultCreateMissingRoles,
        syncRoleMapping: data.idp.defaultSyncRoleMapping,
        syncOrgMapping: data.idp.defaultSyncOrgMapping,
        syncCreateMissingRoles: data.idp.defaultSyncCreateMissingRoles
    });

    // `leftJoin` => every org is a candidate, not only the ones with a policy: an org without one
    // (`policy` is null) gets the IdP defaults, and its org mapping (JMESPath) is
    // evaluated on each user's claims in `resolveOrgMembership` to decide if they join
    const rows = await db
        .select({ orgId: orgs.orgId, policy: idpOrg })
        .from(orgs)
        .leftJoin(
            idpOrg,
            and(eq(idpOrg.orgId, orgs.orgId), eq(idpOrg.idpId, idpId))
        )
        .where(orgId === undefined ? undefined : eq(orgs.orgId, orgId));

    return rows.map(({ orgId, policy }) => {
        const own = policy
            ? effectiveSyncMappings({
                  ...policy,
                  linked: policy.mappingsLinked
              })
            : null;
        return {
            orgId,
            orgMapping: own?.orgMapping || defaults.orgMapping,
            roleMapping: own?.roleMapping || defaults.roleMapping,
            // follows the role mapping: the policy's flag, or the IdP default (same as login)
            createMissingRoles: own?.roleMapping
                ? own.createMissingRoles
                : defaults.createMissingRoles,
            directorySyncDeletions: data.idp.directorySyncDeletions
        };
    });
}

async function syncIdpOrg(
    provider: IDPAPIProvider,
    directory: IDPDirectoryFetchResult,
    target: SyncTarget,
    dryRun: boolean
) {
    // Note
    // username is unique only within IDPs
    // we can have two users with the same username, one in an IDP and another `internal`
    // Which means: a user can have two accounts w/ the same username (email in azure for ex)
    // and each account can have different roles within the same Org

    // ...
    // users are matched on `users.username`, computed from `identifierPath` on the claims
    // (same as login). It should point to an immutable ID (`oid` for azure, `sub` for google)
    // so that renamed users keep their account

    // ...
    // global idps: the org policy's sync mappings, or else the IdP defaults (see `getSyncTargets`)

    /**
     * user =>
     *  user (has roles within) - org
     *
     * algorithm:

        fetch users for org:
            - if user is new to pangolin and idp:
                - if fixed roles:
                    -> create new user in DB
                - if group mapping:
                    - check that the user groups match at least one of the mapped groups:
                        -> create new user in DB
                - if automatic groups:
                    - if create:
                        -> create new user in DB
                    - if not create:
                        - check that group names matches:
                            -> create new user in DB

                -> Add user to Org with the correct roles

            - if user is not new to pangolin and idp:
                - if fixed roles or automatic groups with create :
                    - if user doesn't belongs to org:
                        -> add user to org with the correct roles
                    - else:
                        -> update user roles in org
                - if group mapping matches any role:
                    -> update user roles in org
                - if automatic groups without create still matches groups:
                    -> update user roles in org
                - else:
                    -> remove user from org

            - if user exists in pangolin & IDP but not in remote users:
                -> remove user from org
                */

    const {
        idp: { idpId },
        idpOidcConfig: { identifierPath }
    } = provider.idp;
    const {
        orgId,
        orgMapping,
        roleMapping,
        createMissingRoles,
        directorySyncDeletions
    } = target;

    const existingUsers = await db
        .select()
        .from(users)
        .where(eq(users.idpId, idpId));

    const existingUserOrgs = await db
        .select()
        .from(users)
        .innerJoin(userOrgs, eq(userOrgs.userId, users.userId))
        .where(and(eq(users.idpId, idpId), eq(userOrgs.orgId, orgId)));

    // match on the username, same as login
    const usersByUsername = new Map<string, (typeof existingUsers)[number]>();
    for (const u of existingUsers) {
        usersByUsername.set(u.username, u);
    }

    const existingPangolinUserOrgs = new Map<
        string,
        (typeof existingUserOrgs)[number]
    >();
    for (const u of existingUserOrgs) {
        existingPangolinUserOrgs.set(u.user.userId, u);
    }

    const syncPlan: IdpOrgSyncPlan = {
        idpId: idpId,
        orgId: orgId,
        entries: [],
        failedUserCount: directory.failedUserCount
    };

    const supportsMultiRole = await isLicensedOrSubscribed(
        orgId,
        tierMatrix.fullRbac
    );

    // every user failing is a bug in the provider mapping, not bad entries:
    // fail loudly rather than report a successful sync of nobody
    if (directory.users.length === 0 && directory.failedUserCount > 0) {
        throw new Error(
            `none of the ${directory.failedUserCount} directory user(s) could be read`
        );
    }

    for (const user of directory.users) {
        const claims = provider.toClaims(user);

        const usernameClaim = jmespath.search(claims, identifierPath);

        if (typeof usernameClaim !== "string" || !usernameClaim) {
            syncPlan.entries.push({
                directoryUser: user,
                claims,
                membership: {
                    operation: "unchanged",
                    reason: "noMatchingUserIdentifier"
                },
                user: { operation: "skip" }
            });
            continue;
        }

        const roles = await resolveUserRoles(user, claims, {
            orgId,
            orgMapping,
            roleMapping,
            supportsMultiRole,
            createMissingRoles
        });

        // lowercased, same as login
        const username = usernameClaim.toLowerCase();

        const pangolinUser = usersByUsername.get(username);

        // this is a new user
        if (!pangolinUser) {
            // the user doesn't match any group/role on the org
            if (roles.length === 0) {
                syncPlan.entries.push({
                    directoryUser: user,
                    claims,
                    user: { operation: "skip" },
                    membership: {
                        operation: "unchanged",
                        reason: "noMatchingRoles"
                    }
                });
                continue;
            }

            syncPlan.entries.push({
                directoryUser: user,
                claims,
                user: {
                    operation: "create",
                    data: {
                        userId: generateId(15),
                        username,
                        email: user.email,
                        name: user.name,
                        type: UserType.OIDC,
                        idpId: idpId,
                        emailVerified: true, // OIDC users are always verified
                        dateCreated: new Date().toISOString()
                    }
                },
                membership: { operation: "add", roles }
            });
        } else {
            const membership = existingPangolinUserOrgs.get(
                pangolinUser.userId
            );

            let membershipOperation: UserSyncEntry["membership"];

            if (!membership) {
                membershipOperation =
                    roles.length === 0
                        ? // skip users which don't belong to the org
                          { operation: "unchanged", reason: "noMatchingRoles" }
                        : { operation: "add", roles };
            } else if (membership.userOrgs.autoManaged) {
                if (membership.userOrgs.isOwner) {
                    membershipOperation = {
                        operation: "unchanged",
                        reason: "owner"
                    };
                } else if (roles.length === 0) {
                    membershipOperation = directorySyncDeletions
                        ? { operation: "remove" }
                        : {
                              operation: "unchanged",
                              reason: "deletionsDisabled"
                          };
                } else {
                    membershipOperation = { operation: "updateRoles", roles };
                }
            } else {
                membershipOperation = {
                    operation: "unchanged",
                    reason: "manualMembership"
                };
            }

            syncPlan.entries.push({
                directoryUser: user,
                claims,
                user: {
                    operation: "update",
                    data: {
                        userId: pangolinUser.userId,
                        email: user.email,
                        name: user.name,
                        username
                    }
                },
                membership: membershipOperation
            });
        }
    }

    // users still in the org through sync/provisioning but gone from the directory
    const directoryUserIds = new Set(
        syncPlan.entries.flatMap((e) =>
            e.user.operation === "update" ? [e.user.data.userId] : []
        )
    );
    // a directory user we couldn't identify may be one of these members,
    // so we can't tell who is really gone
    const unidentifiedUserCount = syncPlan.entries.filter(
        (e) =>
            e.membership.operation === "unchanged" &&
            e.membership.reason === "noMatchingUserIdentifier"
    ).length;
    // a user the provider couldn't read isn't in `directory.users` at all, same problem
    const { failedUserCount } = directory;
    if (unidentifiedUserCount > 0) {
        logger.warn(
            `Directory sync: IdP ${idpId}, org ${orgId}: ${unidentifiedUserCount} directory user(s) have no identifier at \`${identifierPath}\`, members missing from the directory are not removed this run`
        );
    }
    if (failedUserCount > 0) {
        logger.warn(
            `Directory sync: IdP ${idpId}, org ${orgId}: ${failedUserCount} directory user(s) couldn't be read, members missing from the directory are not removed this run`
        );
    }
    if (unidentifiedUserCount === 0 && failedUserCount === 0) {
        for (const { user, userOrgs: membership } of existingUserOrgs) {
            if (directoryUserIds.has(user.userId)) continue;
            if (membership.isOwner || !membership.autoManaged) continue;

            syncPlan.entries.push({
                directoryUser: null,
                user: { operation: "unchanged", userId: user.userId },
                membership: directorySyncDeletions
                    ? { operation: "remove" }
                    : { operation: "unchanged", reason: "deletionsDisabled" }
            });
        }
    }

    const [org] = await db.select().from(orgs).where(eq(orgs.orgId, orgId));
    if (!org) {
        throw new Error(`Org ${orgId} not found for directory sync`);
    }

    if (dryRun) {
        return syncPlan;
    }

    // the upsert can return an existing row's userId instead of the generated one
    // if a user is synched in multiple orgs, the generated `userId` will be
    // different when creating the same user, but the `username` will be the same
    const userIdsByUsername = new Map<string, string>();

    // Every existing user and member is planned as an update on every run.
    // Only the ones whose profile or roles really change get written and
    // refreshed, so a sync with no changes doesn't rebuild every device.
    const existingUsersById = new Map(existingUsers.map((u) => [u.userId, u]));
    const profileChangedUserIds = new Set<string>();
    const roleChangedUserIds = new Set<string>();
    // users this sync created (not an existing user matched by the upsert)
    const createdUserIds = new Set<string>();
    const skippedUsernames: string[] = [];

    await db.transaction(async (trx) => {
        // create new users
        // upsert so the same directory user synced into several orgs isn't created twice
        const usersToUpsert = syncPlan.entries.flatMap((e) =>
            e.user.operation === "create" ? [e.user.data] : []
        );
        if (usersToUpsert.length > 0) {
            const upsertedUsers = await trx
                .insert(users)
                .values(usersToUpsert)
                .onConflictDoUpdate({
                    target: [users.idpId, users.username],
                    set: {
                        email: sql`excluded.email`,
                        name: sql`excluded.name`
                    }
                })
                .returning({
                    userId: users.userId,
                    username: users.username
                });

            const generatedUserIds = new Set(
                usersToUpsert.map((u) => u.userId)
            );
            for (const u of upsertedUsers) {
                userIdsByUsername.set(u.username, u.userId);
                if (generatedUserIds.has(u.userId)) {
                    createdUserIds.add(u.userId);
                }
            }
        }

        // update existing users by userId, only when their profile changed
        const usersToUpdate = syncPlan.entries.flatMap((e) => {
            if (e.user.operation !== "update") return [];
            const u = e.user.data;
            const current = existingUsersById.get(u.userId);
            const changed =
                !current ||
                current.username !== u.username ||
                (current.email ?? null) !== (u.email ?? null) ||
                (current.name ?? null) !== (u.name ?? null);
            return changed ? [u] : [];
        });
        for (const u of usersToUpdate) {
            profileChangedUserIds.add(u.userId);
        }
        await Promise.all(
            usersToUpdate.map((u) =>
                trx
                    .update(users)
                    .set(u)
                    .where(
                        and(eq(users.userId, u.userId), eq(users.idpId, idpId))
                    )
            )
        );

        // create the mapped roles missing from the org ("create missing roles"), once for all users
        const missingRoleNames = syncPlan.entries.flatMap((e) =>
            e.membership.operation === "add" ||
            e.membership.operation === "updateRoles"
                ? e.membership.roles
                      .filter((r) => r.id === null)
                      .map((r) => r.name)
                : []
        );
        const createdRoleIds = new Map(
            (await createRoles(orgId, missingRoleNames, trx)).map((r) => [
                r.name,
                r.roleId
            ])
        );
        const toRoleIds = (syncedRoles: SyncedRole[]) => [
            ...new Set(
                syncedRoles.flatMap((r) => {
                    const id = r.id ?? createdRoleIds.get(r.name);
                    return id === undefined ? [] : [id];
                })
            )
        ];

        // the members' current roles, so unchanged roles aren't rewritten
        const currentRoleIdsByUserId = new Map<string, Set<number>>();
        for (const r of await trx
            .select({
                userId: userOrgRoles.userId,
                roleId: userOrgRoles.roleId
            })
            .from(userOrgRoles)
            .where(eq(userOrgRoles.orgId, orgId))) {
            let roleIds = currentRoleIdsByUserId.get(r.userId);
            if (!roleIds) {
                roleIds = new Set();
                currentRoleIdsByUserId.set(r.userId, roleIds);
            }
            roleIds.add(r.roleId);
        }

        const operationOrder = {
            remove: 0,
            updateRoles: 1,
            add: 2,
            unchanged: 3
        } as const;
        const orderedEntries = [...syncPlan.entries].sort(
            (a, b) =>
                operationOrder[a.membership.operation] -
                operationOrder[b.membership.operation]
        );
        for (const entry of orderedEntries) {
            const userId = getEntryUserId(entry, userIdsByUsername);
            if (!userId) continue;

            switch (entry.membership.operation) {
                case "add": {
                    // no seat left: skip this user, apply the rest
                    if (!(await hasUserSeat(orgId, userId, trx))) {
                        skippedUsernames.push(
                            entry.user.operation === "create" ||
                                entry.user.operation === "update"
                                ? (entry.user.data.username ?? userId)
                                : userId
                        );
                        entry.membership = {
                            operation: "unchanged",
                            reason: "userLimitReached"
                        };
                        // don't leave a user this sync created without an org
                        if (createdUserIds.has(userId)) {
                            await trx
                                .delete(users)
                                .where(eq(users.userId, userId));
                            entry.user = { operation: "skip" };
                        }
                        break;
                    }
                    await assignUserToOrg(
                        org,
                        { userId, orgId: orgId, autoManaged: true },
                        toRoleIds(entry.membership.roles),
                        trx
                    );
                    break;
                }
                case "updateRoles": {
                    const nextRoleIds = toRoleIds(entry.membership.roles);
                    const currentRoleIds =
                        currentRoleIdsByUserId.get(userId) ?? new Set();
                    if (
                        nextRoleIds.length === currentRoleIds.size &&
                        nextRoleIds.every((id) => currentRoleIds.has(id))
                    ) {
                        break;
                    }
                    roleChangedUserIds.add(userId);

                    // remove previous roles
                    await trx
                        .delete(userOrgRoles)
                        .where(
                            and(
                                eq(userOrgRoles.userId, userId),
                                eq(userOrgRoles.orgId, orgId)
                            )
                        );
                    // add new roles
                    await trx.insert(userOrgRoles).values(
                        nextRoleIds.map((roleId) => ({
                            userId,
                            orgId: orgId,
                            roleId
                        }))
                    );
                    break;
                }
                case "remove":
                    await removeUserFromOrg(org, userId, trx);
                    break;
            }
        }

        await trx
            .update(idpOrg)
            .set({ lastSyncedAt: Date.now() })
            .where(and(eq(idpOrg.idpId, idpId), eq(idpOrg.orgId, orgId)));
    });

    if (skippedUsernames.length > 0) {
        logger.warn(
            `Directory sync: IdP ${idpId}, org ${orgId}: user limit reached, ${skippedUsernames.length} user(s) not added: ${skippedUsernames.join(", ")}`
        );
    }

    // refresh the users' devices the same way the CRUD routes do
    for (const entry of syncPlan.entries) {
        const userId = getEntryUserId(entry, userIdsByUsername);
        if (!userId) continue;

        // joined or left the org
        if (
            entry.membership.operation === "add" ||
            entry.membership.operation === "remove"
        ) {
            calculateUserClientsForOrgs(userId).catch((error) => {
                logger.error(
                    "Error calculating user clients after directory sync",
                    { error }
                );
            });
        }

        // roles changed
        if (roleChangedUserIds.has(userId)) {
            void pushBlocklistForUser(orgId, userId);
        }

        // name, email or username changed
        if (profileChangedUserIds.has(userId)) {
            pushClientIdentitiesForUser(userId).catch((error) => {
                logger.error(
                    "Error pushing client identities after directory sync",
                    { error }
                );
            });
        }
    }

    if (roleChangedUserIds.size > 0) {
        const orgClients = await db
            .select()
            .from(clients)
            .where(eq(clients.orgId, orgId));
        for (const client of orgClients) {
            if (!client.userId || !roleChangedUserIds.has(client.userId)) {
                continue;
            }
            rebuildClientAssociationsFromClient(client).catch((error) => {
                logger.error(
                    `Error rebuilding client associations for client ${client.clientId} after directory sync`,
                    { error }
                );
            });
        }
    }

    return syncPlan;
}

function getEntryUserId(
    entry: UserSyncEntry,
    userIdsByUsername: Map<string, string>
) {
    switch (entry.user.operation) {
        case "create":
            return userIdsByUsername.get(entry.user.data.username);
        case "update":
            return entry.user.data.userId;
        case "unchanged":
            return entry.user.userId;
        case "skip":
            return undefined;
    }
}

async function resolveUserRoles(
    user: IDPDirectoryUser,
    claims: object,
    mapping: Omit<Parameters<typeof resolveOrgMembership>[0], "claims">
): Promise<SyncedRole[]> {
    if (!user.enabled) return [];

    const membership = await resolveOrgMembership({ claims, ...mapping });
    if (!membership.matched) return [];

    return [
        ...membership.roles.map((role) => ({
            id: role.roleId,
            name: role.name
        })),
        ...membership.missingRoleNames.map((name) => ({ id: null, name }))
    ];
}

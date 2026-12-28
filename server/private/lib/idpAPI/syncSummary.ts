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

import { db, roles, userOrgRoles, users } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import type { IdpOrgSyncPlan, UserSyncEntry } from "./syncWorkflow";

// Turns sync plans into what the "Sync now" endpoints return

export type SyncEntrySummary = {
    username: string | null;
    email: string | null;
    name: string | null;
    user: UserSyncEntry["user"]["operation"];
    membership: UserSyncEntry["membership"]["operation"];
    reason?: string;
    /** Roles after the sync, for "add" and "updateRoles". */
    roles?: string[];
    /** Current roles, for "updateRoles" and "remove". */
    previousRoles?: string[];
    /** The claims built from the directory user, what the mappings ran on (not for removals). */
    claims?: object;
};

export type SyncCounts = {
    usersCreated: number;
    usersUpdated: number;
    membershipsAdded: number;
    membershipsUpdated: number;
    membershipsRemoved: number;
    unchanged: number;
    membershipsSkippedUserLimit: number;
    usersUnreadable: number;
    usersUnidentified: number;
};

/**
 * Rows a preview lists per org at most. Removals are the riskiest changes to
 * review, so they get a much larger share than additions and role changes,
 * which keeps the response small for large directories. The counts still
 * cover every entry.
 */
export const MAX_PREVIEW_REMOVALS = 1000;
export const MAX_PREVIEW_OTHER_CHANGES = 200;

/**
 * The membership changes of a plan, the rows a preview lists: removals first,
 * up to `MAX_PREVIEW_REMOVALS`, then role changes and additions, up to
 * `MAX_PREVIEW_OTHER_CHANGES`.
 */
export function previewChanges(entries: UserSyncEntry[]): {
    changes: UserSyncEntry[];
    /** Changes left out by the caps. */
    truncated: boolean;
} {
    const removals = entries.filter((e) => e.membership.operation === "remove");
    const order = { updateRoles: 0, add: 1 } as const;
    const otherChanges = entries
        .flatMap((e) =>
            e.membership.operation === "updateRoles" ||
            e.membership.operation === "add"
                ? [{ entry: e, rank: order[e.membership.operation] }]
                : []
        )
        .sort((a, b) => a.rank - b.rank)
        .map((c) => c.entry);
    return {
        changes: [
            ...removals.slice(0, MAX_PREVIEW_REMOVALS),
            ...otherChanges.slice(0, MAX_PREVIEW_OTHER_CHANGES)
        ],
        truncated:
            removals.length > MAX_PREVIEW_REMOVALS ||
            otherChanges.length > MAX_PREVIEW_OTHER_CHANGES
    };
}

export function emptySyncCounts(): SyncCounts {
    return {
        usersCreated: 0,
        usersUpdated: 0,
        membershipsAdded: 0,
        membershipsUpdated: 0,
        membershipsRemoved: 0,
        unchanged: 0,
        membershipsSkippedUserLimit: 0,
        usersUnreadable: 0,
        usersUnidentified: 0
    };
}

/** Adds the plan to `counts` (pass the same object to total several orgs). */
export function countSyncEntries(
    plan: Pick<IdpOrgSyncPlan, "entries" | "failedUserCount">,
    counts: SyncCounts = emptySyncCounts()
): SyncCounts {
    let usersUnidentified = 0;
    for (const entry of plan.entries) {
        if (entry.user.operation === "create") counts.usersCreated++;
        if (entry.user.operation === "update") counts.usersUpdated++;
        switch (entry.membership.operation) {
            case "add":
                counts.membershipsAdded++;
                break;
            case "updateRoles":
                counts.membershipsUpdated++;
                break;
            case "remove":
                counts.membershipsRemoved++;
                break;
            case "unchanged":
                counts.unchanged++;
                if (entry.membership.reason === "userLimitReached") {
                    counts.membershipsSkippedUserLimit++;
                }
                if (entry.membership.reason === "noMatchingUserIdentifier") {
                    usersUnidentified++;
                }
                break;
        }
    }
    counts.usersUnreadable = Math.max(
        counts.usersUnreadable,
        plan.failedUserCount
    );
    counts.usersUnidentified = Math.max(
        counts.usersUnidentified,
        usersUnidentified
    );
    return counts;
}

export async function summarizeEntries(
    entries: UserSyncEntry[],
    orgId: string
): Promise<SyncEntrySummary[]> {
    const entryUserId = (e: UserSyncEntry) =>
        e.user.operation === "unchanged"
            ? e.user.userId
            : e.user.operation === "update"
              ? e.user.data.userId
              : undefined;

    // members gone from the directory only carry their userId
    const unchangedUserIds = entries.flatMap((e) =>
        e.user.operation === "unchanged" ? [e.user.userId] : []
    );
    const knownUsers = new Map(
        unchangedUserIds.length === 0
            ? []
            : (
                  await db
                      .select({
                          userId: users.userId,
                          username: users.username,
                          email: users.email,
                          name: users.name
                      })
                      .from(users)
                      .where(inArray(users.userId, unchangedUserIds))
              ).map((u) => [u.userId, u])
    );

    // current roles, to show the old roles next to the new ones (display only)
    const memberUserIds = entries.flatMap((e) => {
        const userId = entryUserId(e);
        return userId &&
            (e.membership.operation === "updateRoles" ||
                e.membership.operation === "remove")
            ? [userId]
            : [];
    });
    const currentRoles = new Map<string, string[]>();
    const manualRoles = new Map<string, string[]>();
    if (memberUserIds.length > 0) {
        const rows = await db
            .select({
                userId: userOrgRoles.userId,
                name: roles.name,
                manuallyAssigned: userOrgRoles.manuallyAssigned
            })
            .from(userOrgRoles)
            .innerJoin(roles, eq(roles.roleId, userOrgRoles.roleId))
            .where(
                and(
                    eq(userOrgRoles.orgId, orgId),
                    inArray(userOrgRoles.userId, memberUserIds)
                )
            );
        for (const row of rows) {
            currentRoles.set(row.userId, [
                ...(currentRoles.get(row.userId) ?? []),
                row.name
            ]);
            if (row.manuallyAssigned) {
                manualRoles.set(row.userId, [
                    ...(manualRoles.get(row.userId) ?? []),
                    row.name
                ]);
            }
        }
    }

    return entries.map((entry) => {
        const userId = entryUserId(entry);
        const summary = summarizeEntry(
            entry,
            entry.user.operation === "unchanged"
                ? knownUsers.get(entry.user.userId)
                : undefined
        );
        // roles an admin added stay next to the synced ones
        const keptManualRoles =
            userId &&
            entry.membership.operation === "updateRoles" &&
            entry.membership.keepManualRoles
                ? (manualRoles.get(userId) ?? [])
                : [];
        return {
            ...summary,
            roles: summary.roles
                ? [...new Set([...summary.roles, ...keptManualRoles])]
                : undefined,
            previousRoles:
                userId &&
                (entry.membership.operation === "updateRoles" ||
                    entry.membership.operation === "remove")
                    ? (currentRoles.get(userId) ?? [])
                    : undefined
        };
    });
}

function summarizeEntry(
    entry: UserSyncEntry,
    knownUser:
        | { username: string; email: string | null; name: string | null }
        | undefined
): SyncEntrySummary {
    const userData =
        entry.user.operation === "create" || entry.user.operation === "update"
            ? entry.user.data
            : (knownUser ?? null);

    return {
        username: userData?.username ?? null,
        email: userData?.email ?? entry.directoryUser?.email ?? null,
        name: userData?.name ?? entry.directoryUser?.name ?? null,
        user: entry.user.operation,
        membership: entry.membership.operation,
        reason:
            entry.membership.operation === "unchanged"
                ? entry.membership.reason
                : undefined,
        roles:
            entry.membership.operation === "add" ||
            entry.membership.operation === "updateRoles"
                ? entry.membership.roles.map((r) => r.name)
                : undefined,
        claims: entry.claims
    };
}

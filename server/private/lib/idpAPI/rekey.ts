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
    db,
    idp,
    idpOidcConfig,
    idpOrg,
    orgs,
    roles,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";
import {
    immutableIdentifierPath,
    supportsApiIntegration,
    usesLegacyIdentifier
} from "@app/lib/idpApiConfig";
import { pushClientIdentitiesForUser } from "@server/lib/clientIdentities";
import logger from "@server/logger";
import { and, count, eq, ne } from "drizzle-orm";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import jmespath from "jmespath";
import { loadApiProvider } from "./loadApiProvider";
import type { IDPAPIProvider, IDPDirectoryFetchResult } from "./types";

/*
 * Identifier migration ("re-key").
 *
 * Google and Azure IdPs created before 1.28 identify users by their email
 * (`identifierPath = "email"`), which can change or be reused. New IdPs use the
 * provider's immutable user ID (`sub` for Google, `oid` for Azure).
 *
 * Users are found by `users.username`, the value of the identifier path, so
 * switching the path alone would make every existing user unrecognizable.
 * The migration reads the directory, finds each existing user by their email
 * (or an alias of it), rewrites their username to the immutable ID and then
 * switches the identifier path, in one transaction. `userId` doesn't change:
 * memberships, roles and sessions stay as they are.
 */

/**
 * - `migrate`: found in the directory, moves to the immutable ID.
 * - `notFound`: not in the directory (anymore), keeps the old username.
 * - `ambiguous`: the email matches several directory users.
 * - `duplicate`: another account here is the same directory user. The one
 *   matching the user's current sign-in email migrates, the others don't.
 * - `taken`: a user with the immutable ID already exists.
 *
 * Everything but `migrate` keeps its old username, so these users won't be
 * recognized at their next sign-in.
 */
export type IdpRekeyUserStatus =
    "migrate" | "notFound" | "ambiguous" | "duplicate" | "taken";

/** A person in the provider's directory. */
export type IdpRekeyDirectoryPerson = {
    /** The immutable ID. */
    id: string;
    name: string | null;
    /** Primary email, what sign-in gives. */
    email: string | null;
    /** False when disabled or suspended in the directory. */
    enabled: boolean;
};

/** An org the account is in, with its roles there. */
export type IdpRekeyMembership = {
    orgId: string;
    orgName: string;
    roles: string[];
};

type PlannedUser = {
    userId: string;
    username: string;
    email: string | null;
    name: string | null;
    status: IdpRekeyUserStatus;
    /**
     * The immutable ID of the person the account matched (not for `notFound`
     * and `ambiguous`). Only `migrate` accounts are moved to it.
     */
    newUsername: string | null;
    /** How the account was found in the directory, `null` when it wasn't. */
    match: { by: "primaryEmail" | "alias"; address: string } | null;
    /** The people the account's address belongs to: one, or several for `ambiguous`. */
    directoryPeople: IdpRekeyDirectoryPerson[];
    /**
     * `duplicate`: the other accounts of the same person (with the one that
     * migrates, if any). `taken`: the account that already has the ID.
     */
    relatedUserIds: string[];
};

/** Another account linked to a listed one (see `relatedUserIds`). */
export type IdpRekeyRelatedAccount =
    | {
          userId: string;
          username: string;
          email: string | null;
          name: string | null;
          status: IdpRekeyUserStatus;
          memberships: IdpRekeyMembership[];
      }
    /** Org IdPs: an account outside the org, not shown. */
    | { hidden: true };

export type IdpRekeyUser = Omit<PlannedUser, "relatedUserIds"> & {
    /** The orgs and roles of the account (org IdPs: only this org). */
    memberships: IdpRekeyMembership[];
    relatedAccounts: IdpRekeyRelatedAccount[];
};

export type IdpRekeyCounts = {
    total: number;
    migrate: number;
    notFound: number;
    /** `ambiguous`, `duplicate` and `taken`. */
    conflicts: number;
};

export type IdpRekeyPlan =
    /** The IdP already uses the immutable ID, or has no API integration. */
    | { status: "notNeeded" }
    /** Users exist, the directory must be read to find their IDs. */
    | {
          status: "needsApiIntegration";
          currentIdentifierPath: string;
          newIdentifierPath: string;
          counts: IdpRekeyCounts;
      }
    /** The directory couldn't be read: the API integration is misconfigured or the provider failed. */
    | { status: "directoryError"; message: string }
    | {
          status: "ready";
          currentIdentifierPath: string;
          newIdentifierPath: string;
          counts: IdpRekeyCounts;
          /** Users needing attention first, at most `MAX_LISTED_USERS`. */
          users: IdpRekeyUser[];
          /** More users than listed (the counts include them all). */
          truncated: boolean;
          /**
           * Org IdPs: the IdP's accounts outside this org. They're migrated
           * too, but only counted: `counts` and `users` cover the org's
           * accounts. `null` when every account is listed.
           */
          notListed: IdpRekeyNotListed | null;
      };

export type IdpRekeyNotListed = {
    counts: IdpRekeyCounts;
    /** Other orgs the IdP is shared with (0: the accounts are in no org). */
    otherOrgCount: number;
};

export type IdpRekeyApplyResult =
    | Exclude<IdpRekeyPlan, { status: "ready" }>
    | { status: "applied"; counts: IdpRekeyCounts };

/** `POST .../identifier-migration`: the preview (`dryRun`) or what was done. */
export type IdpIdentifierMigrationResponse = {
    dryRun: boolean;
    result: IdpRekeyPlan | IdpRekeyApplyResult;
};

const MAX_LISTED_USERS = 1000;

const STATUS_ORDER: Record<IdpRekeyUserStatus, number> = {
    notFound: 0,
    ambiguous: 1,
    duplicate: 2,
    taken: 3,
    migrate: 4
};

function emptyCounts(total: number): IdpRekeyCounts {
    return { total, migrate: 0, notFound: 0, conflicts: 0 };
}

function countStatuses(list: { status: IdpRekeyUserStatus }[]): IdpRekeyCounts {
    const counts = emptyCounts(list.length);
    for (const u of list) {
        if (u.status === "migrate") counts.migrate++;
        else if (u.status === "notFound") counts.notFound++;
        else counts.conflicts++;
    }
    return counts;
}

function lowercaseString(value: unknown): string | null {
    return typeof value === "string" && value !== ""
        ? value.toLowerCase()
        : null;
}

function searchClaims(claims: object, path: string): unknown {
    try {
        return jmespath.search(claims, path);
    } catch {
        return null;
    }
}

type ComputedRekey =
    | Exclude<IdpRekeyPlan, { status: "ready" }>
    | {
          status: "ready";
          currentIdentifierPath: string;
          newIdentifierPath: string;
          counts: IdpRekeyCounts;
          /** Every user of the IdP. */
          planned: PlannedUser[];
      };

/** The migration of every user of the IdP. Reads the directory, writes nothing. */
async function computeRekey(idpId: number): Promise<ComputedRekey> {
    const [existing] = await db
        .select()
        .from(idp)
        .innerJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId))
        .where(eq(idp.idpId, idpId))
        .limit(1);

    if (!existing) {
        throw createHttpError(
            HttpCode.NOT_FOUND,
            `IdP with ID ${idpId} not found`
        );
    }

    const { variant, identifierPath } = existing.idpOidcConfig;
    if (
        !supportsApiIntegration(variant) ||
        !usesLegacyIdentifier(variant, identifierPath)
    ) {
        return { status: "notNeeded" };
    }
    const newIdentifierPath = immutableIdentifierPath(variant);

    const idpUsers = await db
        .select({
            userId: users.userId,
            username: users.username,
            email: users.email,
            name: users.name
        })
        .from(users)
        .where(eq(users.idpId, idpId));

    const base = {
        currentIdentifierPath: identifierPath,
        newIdentifierPath
    };

    // nothing to look up: the migration only switches the identifier path
    if (idpUsers.length === 0) {
        return {
            status: "ready",
            ...base,
            counts: emptyCounts(0),
            planned: []
        };
    }

    if (!existing.idp.apiIntegrationEnabled) {
        return {
            status: "needsApiIntegration",
            ...base,
            counts: emptyCounts(idpUsers.length)
        };
    }

    // a misconfigured API integration is a result, not a server error: the
    // provider's message tells the admin what to fix
    let provider: IDPAPIProvider;
    let directory: IDPDirectoryFetchResult;
    try {
        const loaded = await loadApiProvider(idpId);
        if (loaded instanceof Error) {
            throw loaded;
        }
        provider = loaded;
        directory = await provider.fetchAllDirectoryUsers();
        // an unread user would be planned as `notFound` and miss the migration
        if (directory.failedUserCount > 0) {
            throw new Error(
                `${directory.failedUserCount} directory user(s) couldn't be read`
            );
        }
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn(
            `Identifier migration: couldn't read the directory of IdP ${idpId}: ${message}`
        );
        return {
            status: "directoryError",
            message: message || "No error details from the provider"
        };
    }

    // the address sign-in gives each directory user (their primary email) ->
    // their immutable IDs, and every other address they're known by (aliases)
    const idsBySignInValue = new Map<string, Set<string>>();
    const peopleById = new Map<string, IdpRekeyDirectoryPerson>();
    const idsByAddress = new Map<string, Set<string>>();
    const addId = (map: Map<string, Set<string>>, key: string, id: string) => {
        let ids = map.get(key);
        if (!ids) {
            ids = new Set();
            map.set(key, ids);
        }
        ids.add(id);
    };
    for (const directoryUser of directory.users) {
        const claims = provider.toClaims(directoryUser);
        const newId = lowercaseString(searchClaims(claims, newIdentifierPath));
        if (!newId) {
            continue;
        }
        peopleById.set(newId, {
            id: newId,
            name: directoryUser.name,
            email: directoryUser.email,
            enabled: directoryUser.enabled
        });
        // the value the old identifier path gives, as at sign-in
        const signInValue = lowercaseString(
            searchClaims(claims, identifierPath)
        );
        if (signInValue) {
            addId(idsBySignInValue, signInValue, newId);
            addId(idsByAddress, signInValue, newId);
        }
        for (const address of directoryUser.emailAliases ?? []) {
            addId(idsByAddress, address, newId);
        }
    }

    const userIdsByUsername = new Map(
        idpUsers.map((u) => [u.username, u.userId])
    );
    // users whose username is what sign-in gives today: the account in use
    const signInMatches = new Set<string>();
    const planned: PlannedUser[] = idpUsers.map((u) => {
        const username = u.username.toLowerCase();
        // the sign-in value wins over aliases: an address can be one person's
        // primary email and an old alias of someone else
        const signInIds = idsBySignInValue.get(username);
        const ids = signInIds?.size ? signInIds : idsByAddress.get(username);
        let status: IdpRekeyUserStatus = "migrate";
        let newUsername: string | null = null;
        const relatedUserIds: string[] = [];
        if (!ids || ids.size === 0) {
            status = "notFound";
        } else if (ids.size > 1) {
            status = "ambiguous";
        } else {
            newUsername = [...ids][0];
            if (signInIds?.size) {
                signInMatches.add(u.userId);
            }
            const holder = userIdsByUsername.get(newUsername);
            if (holder) {
                status = "taken";
                relatedUserIds.push(holder);
            }
        }
        return {
            ...u,
            status,
            newUsername,
            match: ids?.size
                ? {
                      by: signInIds?.size ? "primaryEmail" : "alias",
                      address: username
                  }
                : null,
            directoryPeople: [...(ids ?? [])].flatMap((id) => {
                const person = peopleById.get(id);
                return person ? [person] : [];
            }),
            relatedUserIds
        };
    });

    // several accounts here for the same person (e.g. one left under an old
    // address after their email was renamed): the account matching what
    // sign-in gives today is the one in use and migrates. Without exactly one
    // such account, none can be picked safely.
    const usersByNewId = new Map<string, PlannedUser[]>();
    for (const u of planned) {
        if (u.status !== "migrate" || !u.newUsername) continue;
        const list = usersByNewId.get(u.newUsername) ?? [];
        list.push(u);
        usersByNewId.set(u.newUsername, list);
    }
    for (const list of usersByNewId.values()) {
        if (list.length < 2) continue;
        const inUse = list.filter((u) => signInMatches.has(u.userId));
        for (const u of list) {
            u.relatedUserIds = list
                .filter((other) => other !== u)
                .map((other) => other.userId);
            if (inUse.length === 1 && u === inUse[0]) continue;
            u.status = "duplicate";
        }
    }

    return {
        status: "ready",
        ...base,
        counts: countStatuses(planned),
        planned
    };
}

/**
 * What the migration would do for this IdP. Reads the directory, writes nothing.
 *
 * @param visibleOrgId Org IdPs: only list the users of this org (an org IdP can
 *   be shared between orgs, whose admins shouldn't see each other's users).
 */
export async function planIdpRekey(
    idpId: number,
    { visibleOrgId }: { visibleOrgId?: string } = {}
): Promise<IdpRekeyPlan> {
    const computed = await computeRekey(idpId);
    if (computed.status !== "ready") {
        return computed;
    }
    const { planned, ...rest } = computed;

    let visible = planned;
    let isVisible = (_userId: string) => true;
    let notListed: IdpRekeyNotListed | null = null;
    if (visibleOrgId && planned.length > 0) {
        // the org's members, not an IN list: an IdP can have many users
        const members = await db
            .select({ userId: userOrgs.userId })
            .from(userOrgs)
            .where(eq(userOrgs.orgId, visibleOrgId));
        const memberIds = new Set(members.map((m) => m.userId));
        isVisible = (userId) => memberIds.has(userId);
        visible = planned.filter((u) => isVisible(u.userId));

        const hidden = planned.filter((u) => !isVisible(u.userId));
        if (hidden.length > 0) {
            const [{ otherOrgCount }] = await db
                .select({ otherOrgCount: count() })
                .from(idpOrg)
                .where(
                    and(eq(idpOrg.idpId, idpId), ne(idpOrg.orgId, visibleOrgId))
                );
            notListed = { counts: countStatuses(hidden), otherOrgCount };
        }
    }

    visible.sort(
        (a, b) =>
            STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
            (a.email ?? a.username).localeCompare(b.email ?? b.username)
    );
    const listed = visible.slice(0, MAX_LISTED_USERS);

    const memberships = await loadMemberships(idpId, visibleOrgId);
    const plannedById = new Map(planned.map((u) => [u.userId, u]));

    return {
        ...rest,
        // the org's accounts, to match the list
        counts: notListed ? countStatuses(visible) : rest.counts,
        users: listed.map(({ relatedUserIds, ...u }) => ({
            ...u,
            memberships: memberships.get(u.userId) ?? [],
            relatedAccounts: relatedUserIds.map(
                (relatedId): IdpRekeyRelatedAccount => {
                    const related = plannedById.get(relatedId);
                    if (!related || !isVisible(relatedId)) {
                        return { hidden: true };
                    }
                    return {
                        userId: related.userId,
                        username: related.username,
                        email: related.email,
                        name: related.name,
                        status: related.status,
                        memberships: memberships.get(relatedId) ?? []
                    };
                }
            )
        })),
        truncated: visible.length > MAX_LISTED_USERS,
        notListed
    };
}

/**
 * The orgs and roles of every user of the IdP, by user ID, in one query.
 * With `orgId`, only that org.
 */
async function loadMemberships(
    idpId: number,
    orgId?: string
): Promise<Map<string, IdpRekeyMembership[]>> {
    const rows = await db
        .select({
            userId: userOrgs.userId,
            orgId: orgs.orgId,
            orgName: orgs.name,
            roleName: roles.name
        })
        .from(userOrgs)
        .innerJoin(users, eq(users.userId, userOrgs.userId))
        .innerJoin(orgs, eq(orgs.orgId, userOrgs.orgId))
        .leftJoin(
            userOrgRoles,
            and(
                eq(userOrgRoles.userId, userOrgs.userId),
                eq(userOrgRoles.orgId, userOrgs.orgId)
            )
        )
        .leftJoin(roles, eq(roles.roleId, userOrgRoles.roleId))
        .where(
            and(
                eq(users.idpId, idpId),
                orgId ? eq(userOrgs.orgId, orgId) : undefined
            )
        );

    const byUser = new Map<string, Map<string, IdpRekeyMembership>>();
    for (const row of rows) {
        let byOrg = byUser.get(row.userId);
        if (!byOrg) {
            byOrg = new Map();
            byUser.set(row.userId, byOrg);
        }
        let membership = byOrg.get(row.orgId);
        if (!membership) {
            membership = { orgId: row.orgId, orgName: row.orgName, roles: [] };
            byOrg.set(row.orgId, membership);
        }
        if (row.roleName && !membership.roles.includes(row.roleName)) {
            membership.roles.push(row.roleName);
        }
    }

    return new Map(
        [...byUser].map(([userId, byOrg]) => [
            userId,
            [...byOrg.values()].sort((a, b) =>
                a.orgName.localeCompare(b.orgName)
            )
        ])
    );
}

/**
 * Runs the migration: plans it again (the directory may have changed since the
 * preview), moves the found users to their immutable ID and switches the
 * identifier path, in one transaction. Returns the counts of what was done.
 */
export async function applyIdpRekey(
    idpId: number
): Promise<IdpRekeyApplyResult> {
    const computed = await computeRekey(idpId);
    if (computed.status !== "ready") {
        return computed;
    }

    const movedUserIds: string[] = [];
    await db.transaction(async (trx) => {
        for (const u of computed.planned) {
            if (u.status !== "migrate" || !u.newUsername) continue;
            const moved = await trx
                .update(users)
                .set({ username: u.newUsername })
                .where(
                    and(
                        eq(users.userId, u.userId),
                        eq(users.idpId, idpId),
                        // skipped if the user changed since the plan
                        eq(users.username, u.username)
                    )
                )
                .returning({ userId: users.userId });
            movedUserIds.push(...moved.map((m) => m.userId));
        }
        await trx
            .update(idpOidcConfig)
            .set({ identifierPath: computed.newIdentifierPath })
            .where(eq(idpOidcConfig.idpId, idpId));
    });

    // the username is forwarded as a Remote-* header
    for (const userId of movedUserIds) {
        pushClientIdentitiesForUser(userId).catch((error) => {
            logger.error(
                `Error pushing client identities for user ${userId} after identifier migration`,
                { error }
            );
        });
    }

    logger.info(
        `Identifier migration: IdP ${idpId} now identifies users by \`${computed.newIdentifierPath}\` (was \`${computed.currentIdentifierPath}\`): ${computed.counts.migrate} user(s) moved, ${computed.counts.notFound} not found in the directory, ${computed.counts.conflicts} conflict(s)`
    );

    return { status: "applied", counts: computed.counts };
}

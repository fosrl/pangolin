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

// Limits on an org's custom DNS lists. Every list of an org is parsed into
// memory at once when a device's query log is tagged (see listMatcher.ts), on
// whichever node receives it, so the total has to stay small enough for one
// node. On SaaS many orgs share a node, so the limits are lower there.

import { db, dnsBlockLists } from "@server/db";
import { and, count, eq, ne, sum } from "drizzle-orm";
import { build } from "@server/build";
import { lockManager } from "#private/lib/lock";

export const DNS_ORG_MAX_LISTS = build === "saas" ? 50 : 200;
export const DNS_ORG_MAX_DOMAINS = build === "saas" ? 1_000_000 : 5_000_000;

// Held only around checking the limits and writing the list, never around a
// download, so waiting a few seconds for it is plenty.
const LOCK_TTL_MS = 30_000;
const LOCK_RETRIES = 7;
const LOCK_RETRY_DELAY_MS = 50;

export class OrgListsBusyError extends Error {
    constructor() {
        super(
            "Another change to this organization's DNS lists is in progress, try again"
        );
    }
}

export type OrgListUsage = { lists: number; domains: number };

/** How many lists the org has and their domains, leaving one list out. */
export async function getOrgListUsage(
    orgId: string,
    excludeListId?: number
): Promise<OrgListUsage> {
    const [row] = await db
        .select({
            lists: count(),
            domains: sum(dnsBlockLists.domainCount)
        })
        .from(dnsBlockLists)
        .where(
            and(
                eq(dnsBlockLists.orgId, orgId),
                excludeListId === undefined
                    ? undefined
                    : ne(dnsBlockLists.dnsBlockListId, excludeListId)
            )
        );
    return {
        lists: Number(row?.lists ?? 0),
        domains: Number(row?.domains ?? 0)
    };
}

/** Why the org can't get another list, or null if it can. */
export function listCountLimitError(usage: OrgListUsage): string | null {
    if (usage.lists < DNS_ORG_MAX_LISTS) return null;
    return `An organization can have at most ${DNS_ORG_MAX_LISTS} DNS lists`;
}

/**
 * Why a list can't go from `previous` to `next` domains while the org's other
 * lists have `others`, or null if it can. A list may always keep or shrink its
 * size, so an org that is already over the limit (lists from before it, or a
 * lowered limit) keeps working but can't grow.
 */
export function domainLimitError(
    others: number,
    previous: number,
    next: number
): string | null {
    if (next <= previous || others + next <= DNS_ORG_MAX_DOMAINS) return null;
    return `An organization's DNS lists can have at most ${DNS_ORG_MAX_DOMAINS} domains in total; its other lists have ${others}`;
}

/**
 * Runs fn holding the org's DNS list lock, so two changes can't both pass the
 * limit checks and then both write. Throws OrgListsBusyError if the lock
 * can't be had.
 */
export async function withOrgListsLock<T>(
    orgId: string,
    fn: () => Promise<T>
): Promise<T> {
    const key = `dns-lists:org:${orgId}`;
    const token = await lockManager.acquireLock(
        key,
        LOCK_TTL_MS,
        LOCK_RETRIES,
        LOCK_RETRY_DELAY_MS
    );
    if (!token) throw new OrgListsBusyError();
    try {
        return await fn();
    } finally {
        await lockManager.releaseLock(key, token);
    }
}

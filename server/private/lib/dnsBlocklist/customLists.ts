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

import { db, dnsBlockLists, roleDnsBlockLists, Transaction } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import type { CustomListSnapshot } from "@server/lib/dnsBlocklist/customLists";

export type { CustomListSnapshot };

// The stored domains are already normalized, one per line, but loading and
// splitting a list of a few hundred thousand on every resolve adds up. Keep
// the sets of recently used lists, up to a total number of domains. The key
// changes whenever a list's domains do, so entries are never stale.
const PARSED_CACHE_MAX_DOMAINS = 3_000_000;
const parsedCache = new Map<string, ReadonlySet<string>>();
let parsedCacheDomains = 0;

function parsedKey(listId: number, updatedAt: number): string {
    return `${listId}@${updatedAt}`;
}

function getCachedDomains(key: string): ReadonlySet<string> | undefined {
    const cached = parsedCache.get(key);
    if (cached) {
        // move to the end so it is evicted last
        parsedCache.delete(key);
        parsedCache.set(key, cached);
    }
    return cached;
}

function cacheDomains(key: string, domains: ReadonlySet<string>) {
    parsedCache.set(key, domains);
    parsedCacheDomains += domains.size;
    while (
        parsedCacheDomains > PARSED_CACHE_MAX_DOMAINS &&
        parsedCache.size > 1
    ) {
        const [oldestKey, oldest] = parsedCache.entries().next().value!;
        parsedCache.delete(oldestKey);
        parsedCacheDomains -= oldest.size;
    }
}

type ListMeta = {
    dnsBlockListId: number;
    name: string;
    showBlockPage: boolean;
    listType: string;
    updatedAt: number;
};

/** Snapshots of these lists, loading domains only for lists not cached. */
async function snapshotLists(lists: ListMeta[]): Promise<CustomListSnapshot[]> {
    const missing = lists.filter(
        (l) => !parsedCache.has(parsedKey(l.dnsBlockListId, l.updatedAt))
    );
    const loaded = new Map<number, ReadonlySet<string>>();
    if (missing.length > 0) {
        const rows = await db
            .select({
                dnsBlockListId: dnsBlockLists.dnsBlockListId,
                updatedAt: dnsBlockLists.updatedAt,
                domains: dnsBlockLists.domains
            })
            .from(dnsBlockLists)
            .where(
                inArray(
                    dnsBlockLists.dnsBlockListId,
                    missing.map((l) => l.dnsBlockListId)
                )
            );
        for (const row of rows) {
            const domains = new Set(
                row.domains.split("\n").filter((d) => d.length > 0)
            );
            loaded.set(row.dnsBlockListId, domains);
            cacheDomains(parsedKey(row.dnsBlockListId, row.updatedAt), domains);
        }
    }

    const snapshots: CustomListSnapshot[] = [];
    for (const list of lists) {
        const domains =
            getCachedDomains(parsedKey(list.dnsBlockListId, list.updatedAt)) ??
            loaded.get(list.dnsBlockListId);
        // Deleted between the two queries
        if (!domains) continue;
        const listType = list.listType === "allow" ? "allow" : "block";
        const showBlockPage = listType === "block" && list.showBlockPage;
        snapshots.push({
            listId: list.dnsBlockListId,
            name: list.name,
            key: `${list.dnsBlockListId}@${list.updatedAt}${listType === "allow" ? ":allow" : ""}${showBlockPage ? ":page" : ""}`,
            domains,
            showBlockPage,
            listType
        });
    }
    return snapshots;
}

const listMetaColumns = {
    dnsBlockListId: dnsBlockLists.dnsBlockListId,
    name: dnsBlockLists.name,
    showBlockPage: dnsBlockLists.showBlockPage,
    listType: dnsBlockLists.listType,
    updatedAt: dnsBlockLists.updatedAt
};

export async function getCustomListsForRoles(
    orgId: string,
    roleIds: number[]
): Promise<CustomListSnapshot[]> {
    if (roleIds.length === 0) return [];

    const selected = await db
        .select({ dnsBlockListId: roleDnsBlockLists.dnsBlockListId })
        .from(roleDnsBlockLists)
        .where(inArray(roleDnsBlockLists.roleId, roleIds));
    const listIds = [...new Set(selected.map((r) => r.dnsBlockListId))];
    if (listIds.length === 0) return [];

    const lists = await db
        .select(listMetaColumns)
        .from(dnsBlockLists)
        .where(
            and(
                inArray(dnsBlockLists.dnsBlockListId, listIds),
                eq(dnsBlockLists.orgId, orgId)
            )
        );
    return snapshotLists(lists);
}

export async function getCustomListsForOrg(
    orgId: string
): Promise<CustomListSnapshot[]> {
    const lists = await db
        .select(listMetaColumns)
        .from(dnsBlockLists)
        .where(eq(dnsBlockLists.orgId, orgId));
    return snapshotLists(lists);
}

export async function getRoleListIds(roleId: number): Promise<number[]> {
    const rows = await db
        .select({ dnsBlockListId: roleDnsBlockLists.dnsBlockListId })
        .from(roleDnsBlockLists)
        .where(eq(roleDnsBlockLists.roleId, roleId));
    return rows.map((r) => r.dnsBlockListId);
}

export async function allListsBelongToOrg(
    orgId: string,
    listIds: number[]
): Promise<boolean> {
    if (listIds.length === 0) return true;
    const found = await db
        .select({ id: dnsBlockLists.dnsBlockListId })
        .from(dnsBlockLists)
        .where(
            and(
                inArray(dnsBlockLists.dnsBlockListId, listIds),
                eq(dnsBlockLists.orgId, orgId)
            )
        );
    return found.length === listIds.length;
}

export async function setRoleListIds(
    trx: Transaction,
    roleId: number,
    listIds: number[]
): Promise<void> {
    await trx
        .delete(roleDnsBlockLists)
        .where(eq(roleDnsBlockLists.roleId, roleId));
    if (listIds.length > 0) {
        await trx
            .insert(roleDnsBlockLists)
            .values(
                listIds.map((dnsBlockListId) => ({ roleId, dnsBlockListId }))
            );
    }
}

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
import { build } from "@server/build";
import type { CustomListSnapshot } from "@server/lib/dnsBlocklist/customLists";

export type { CustomListSnapshot };

// The stored domains are already normalized, one per line, but loading and
// splitting a list of a few hundred thousand on every resolve adds up. Keep
// the sets of recently used lists, up to a total number of domains (about 110
// bytes each). The key changes whenever a list's domains do, so entries are
// never stale. On SaaS many orgs share a node, so it keeps less; that is the
// most one org can have (DNS_ORG_MAX_DOMAINS), so an org's lists still fit.
const PARSED_CACHE_MAX_DOMAINS = build === "saas" ? 1_000_000 : 3_000_000;
// Lists missing from the cache are read from the database in batches of about
// this many domains, so a large org's lists aren't all in one query result.
const LOAD_BATCH_DOMAINS = 500_000;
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

/** What is needed to snapshot a list, without its domains. */
export type ListMeta = {
    dnsBlockListId: number;
    name: string;
    showBlockPage: boolean;
    listType: string;
    domainCount: number;
    updatedAt: number;
};

async function loadDomains(
    lists: ListMeta[],
    into: Map<number, ReadonlySet<string>>
): Promise<void> {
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
                lists.map((l) => l.dnsBlockListId)
            )
        );
    for (const row of rows) {
        const domains = new Set(
            row.domains.split("\n").filter((d) => d.length > 0)
        );
        into.set(row.dnsBlockListId, domains);
        cacheDomains(parsedKey(row.dnsBlockListId, row.updatedAt), domains);
    }
}

/** Whether the domains of this version of the list are in the cache. */
export function isListCached(list: ListMeta): boolean {
    return parsedCache.has(parsedKey(list.dnsBlockListId, list.updatedAt));
}

/** Snapshots of these lists, loading domains only for lists not cached. */
export async function snapshotLists(
    lists: ListMeta[]
): Promise<CustomListSnapshot[]> {
    // Take the cached sets first: loading the others can evict them from the
    // cache before this call is done with them.
    const domainsById = new Map<number, ReadonlySet<string>>();
    const missing: ListMeta[] = [];
    for (const list of lists) {
        const cached = getCachedDomains(
            parsedKey(list.dnsBlockListId, list.updatedAt)
        );
        if (cached) domainsById.set(list.dnsBlockListId, cached);
        else missing.push(list);
    }

    let batch: ListMeta[] = [];
    let batchDomains = 0;
    for (const list of missing) {
        if (
            batch.length > 0 &&
            batchDomains + list.domainCount > LOAD_BATCH_DOMAINS
        ) {
            await loadDomains(batch, domainsById);
            batch = [];
            batchDomains = 0;
        }
        batch.push(list);
        batchDomains += list.domainCount;
    }
    if (batch.length > 0) await loadDomains(batch, domainsById);

    const snapshots: CustomListSnapshot[] = [];
    for (const list of lists) {
        const domains = domainsById.get(list.dnsBlockListId);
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
    domainCount: dnsBlockLists.domainCount,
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

/** Every custom list of the org, block and allow, without domains. */
export async function getOrgListMeta(orgId: string): Promise<ListMeta[]> {
    return db
        .select(listMetaColumns)
        .from(dnsBlockLists)
        .where(eq(dnsBlockLists.orgId, orgId));
}

export async function getCustomListsForOrg(
    orgId: string
): Promise<CustomListSnapshot[]> {
    return snapshotLists(await getOrgListMeta(orgId));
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

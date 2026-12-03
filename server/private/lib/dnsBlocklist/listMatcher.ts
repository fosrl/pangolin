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

// Works out which lists a logged DNS query matched, so the query log can be
// filtered and summarized by list ("who visits social media"). Every query is
// checked against every built-in category and every custom list of the org,
// whether or not the device's roles use them, using the same rule as olm: an
// entry matches itself and its subdomains.

import logger from "@server/logger";
import { domainOrParentIn } from "@server/lib/dnsBlocklist/parse";
import {
    DNS_BLOCK_CATEGORIES,
    getBlocklistSource
} from "@server/lib/dnsBlocklist/source";
import { getCustomListsForOrg } from "#private/lib/dnsBlocklist/customLists";

/** "cat:<category>" or "custom:<dnsBlockListId>". */
export type DnsListKey = string;

export function categoryListKey(category: string): DnsListKey {
    return `cat:${category}`;
}

export function customListKey(listId: number): DnsListKey {
    return `custom:${listId}`;
}

type NamedSet = { key: DnsListKey; domains: ReadonlySet<string> };

// Custom lists change rarely, while every device of an org reports a batch
// about once a minute, so keep each org's sets for a short while.
const ORG_LISTS_TTL_MS = 60_000;
const orgLists = new Map<string, { at: number; sets: NamedSet[] }>();

async function getOrgSets(orgId: string): Promise<NamedSet[]> {
    const cached = orgLists.get(orgId);
    if (cached && Date.now() - cached.at < ORG_LISTS_TTL_MS) {
        return cached.sets;
    }
    const lists = await getCustomListsForOrg(orgId);
    const sets = lists.map((l) => ({
        key: customListKey(l.listId),
        domains: l.domains
    }));
    orgLists.set(orgId, { at: Date.now(), sets });
    return sets;
}

async function getCategorySets(): Promise<NamedSet[]> {
    const source = getBlocklistSource();
    const sets: NamedSet[] = [];
    for (const category of DNS_BLOCK_CATEGORIES) {
        try {
            sets.push({
                key: categoryListKey(category),
                domains: await source.getCategoryDomains(category)
            });
        } catch (error) {
            // A category that can't be loaded just tags nothing for now.
            logger.debug(
                `DNS list matcher: category ${category} unavailable: ${error}`
            );
        }
    }
    return sets;
}

/**
 * Returns a function giving the list keys a domain matches, for the lists of
 * one org as they are now.
 */
export async function getListMatcher(
    orgId: string
): Promise<(domain: string) => DnsListKey[]> {
    const sets = [...(await getCategorySets()), ...(await getOrgSets(orgId))];
    return (domain) => {
        const keys: DnsListKey[] = [];
        for (const set of sets) {
            if (domainOrParentIn(domain, set.domains)) keys.push(set.key);
        }
        return keys;
    };
}

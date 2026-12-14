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

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { db, dnsBlockLists } from "@server/db";
import { createTestOrg, deleteTestOrg } from "@test/db";
import {
    DNS_ORG_MAX_DOMAINS,
    DNS_ORG_MAX_LISTS,
    domainLimitError,
    getOrgListUsage,
    listCountLimitError
} from "./orgLimits";
import { getCustomListsForOrg } from "./customLists";

describe("domainLimitError", () => {
    test("allows a list that keeps the org within the limit", () => {
        assert.equal(domainLimitError(DNS_ORG_MAX_DOMAINS - 10, 0, 10), null);
    });

    test("refuses a list that takes the org over the limit", () => {
        assert.match(
            domainLimitError(DNS_ORG_MAX_DOMAINS - 10, 0, 11) ?? "",
            /at most/
        );
    });

    test("lets a list in an org over the limit keep or shrink its size", () => {
        assert.equal(domainLimitError(DNS_ORG_MAX_DOMAINS, 500, 500), null);
        assert.equal(domainLimitError(DNS_ORG_MAX_DOMAINS, 500, 100), null);
    });

    test("doesn't let a list in an org over the limit grow", () => {
        assert.notEqual(domainLimitError(DNS_ORG_MAX_DOMAINS, 500, 501), null);
    });
});

describe("listCountLimitError", () => {
    test("allows lists up to the limit", () => {
        assert.equal(
            listCountLimitError({ lists: DNS_ORG_MAX_LISTS - 1, domains: 0 }),
            null
        );
    });

    test("refuses a list past the limit", () => {
        assert.notEqual(
            listCountLimitError({ lists: DNS_ORG_MAX_LISTS, domains: 0 }),
            null
        );
    });
});

describe("org list usage and snapshots", () => {
    let orgId: string;
    let firstId: number;

    before(async () => {
        orgId = await createTestOrg();
        // domainCount is only metadata to the code under test; large values
        // make getCustomListsForOrg load the two lists in separate batches.
        const rows = await db
            .insert(dnsBlockLists)
            .values([
                {
                    orgId,
                    name: "first",
                    domains: "a.example.com\nb.example.com",
                    domainCount: 400_000,
                    updatedAt: 1
                },
                {
                    orgId,
                    name: "second",
                    domains: "c.example.com",
                    domainCount: 300_000,
                    updatedAt: 1
                }
            ])
            .returning({ dnsBlockListId: dnsBlockLists.dnsBlockListId });
        firstId = rows[0].dnsBlockListId;
    });

    after(async () => {
        await deleteTestOrg(orgId);
    });

    test("counts the org's lists and domains", async () => {
        assert.deepEqual(await getOrgListUsage(orgId), {
            lists: 2,
            domains: 700_000
        });
    });

    test("leaves out the excluded list", async () => {
        assert.deepEqual(await getOrgListUsage(orgId, firstId), {
            lists: 1,
            domains: 300_000
        });
    });

    test("snapshots every list when they are loaded in batches", async () => {
        const snapshots = await getCustomListsForOrg(orgId);
        const byName = new Map(
            snapshots.map((s) => [s.name, [...s.domains].sort()])
        );
        assert.deepEqual(
            byName,
            new Map([
                ["first", ["a.example.com", "b.example.com"]],
                ["second", ["c.example.com"]]
            ])
        );
    });
});

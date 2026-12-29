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

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    domainNamespaces,
    domains,
    resources,
    siteResources,
    userOrgs,
    users
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import {
    disableProvidedDomainResources,
    listEnabledProvidedDomainResources
} from "./providedDomainResources";

const providedId = testId("provided");
const ownId = testId("own");
const userId = testId("user");
const orgIds: string[] = [];

async function createOrgWithResources(): Promise<string> {
    const orgId = await createTestOrg();
    orgIds.push(orgId);
    for (const domainId of [providedId, ownId]) {
        await db.insert(resources).values({
            orgId,
            niceId: testId("resource"),
            name: domainId,
            mode: "http",
            domainId,
            fullDomain: `${orgId}.${domainId}`
        });
        await db.insert(siteResources).values({
            orgId,
            niceId: testId("site-resource"),
            name: domainId,
            mode: "http",
            domainId,
            fullDomain: `private-${orgId}.${domainId}`
        });
    }
    return orgId;
}

async function enabledByDomain(
    table: typeof resources | typeof siteResources,
    orgId: string
) {
    const rows = await db
        .select({ domainId: table.domainId, enabled: table.enabled })
        .from(table)
        .where(eq(table.orgId, orgId));
    return Object.fromEntries(rows.map((r) => [r.domainId, r.enabled]));
}

before(async () => {
    for (const domainId of [providedId, ownId]) {
        await db.insert(domains).values({
            domainId,
            baseDomain: domainId,
            type: "wildcard",
            verified: true
        });
    }
    await db
        .insert(domainNamespaces)
        .values({ domainNamespaceId: providedId, domainId: providedId });
});

after(async () => {
    for (const orgId of orgIds) await deleteTestOrg(orgId);
    await db.delete(users).where(eq(users.userId, userId));
    await db
        .delete(domainNamespaces)
        .where(eq(domainNamespaces.domainNamespaceId, providedId));
    for (const domainId of [providedId, ownId]) {
        await db.delete(domains).where(eq(domains.domainId, domainId));
    }
});

test("disables only the org's resources on provided domains", async () => {
    const orgId = await createOrgWithResources();
    const otherOrgId = await createOrgWithResources();

    assert.equal((await listEnabledProvidedDomainResources(orgId)).length, 2);
    assert.equal((await disableProvidedDomainResources(orgId)).length, 2);

    const expected = { [providedId]: false, [ownId]: true };
    assert.deepEqual(await enabledByDomain(resources, orgId), expected);
    assert.deepEqual(await enabledByDomain(siteResources, orgId), expected);
    assert.deepEqual(await listEnabledProvidedDomainResources(orgId), []);

    const untouched = { [providedId]: true, [ownId]: true };
    assert.deepEqual(await enabledByDomain(resources, otherOrgId), untouched);
});

test("leaves orgs with a grandfathered owner alone", async () => {
    const orgId = await createOrgWithResources();
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: "2026-01-01T00:00:00.000Z"
    });
    await db.insert(userOrgs).values({ userId, orgId, isOwner: true });

    assert.deepEqual(await disableProvidedDomainResources(orgId), []);
    assert.deepEqual(await enabledByDomain(resources, orgId), {
        [providedId]: true,
        [ownId]: true
    });
});

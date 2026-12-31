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
    certificates,
    db,
    domains,
    exitNodes,
    resources,
    sites,
    targets
} from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { queryParkedCertDomains } from "./parkedCertDomains";

// Every name hangs off a random test id, so nothing collides with real
// resources or certificates in the dev database.
const id = testId("parked");
const base = `${id}.example.com`;
const wildcardBase = `${id}.example.net`;

const host = {
    noTargets: `notargets.${base}`,
    siteNeverConnected: `waiting.${base}`,
    routed: `routed.${base}`,
    disabledTarget: `disabledtarget.${base}`,
    noCert: `nocert.${base}`,
    expiredCert: `expired.${base}`,
    noSsl: `nossl.${base}`,
    disabled: `disabled.${base}`,
    tcp: `tcp.${base}`,
    underWildcard: `app.${wildcardBase}`,
    wildcardResource: `*.${wildcardBase}`,
    wildcardOwnName: wildcardBase,
    twoLevelsUnderWildcard: `a.b.${wildcardBase}`,
    wildcardUnderWildcard: `*.app.${wildcardBase}`,
    underStarredWildcard: `app.starred.${base}`,
    starredResource: `*.starred.${base}`
};

const now = Math.floor(Date.now() / 1000);
const certDomains: string[] = [];
let orgId: string;
let domainId: string;
let exitNodeId: number;

before(async () => {
    orgId = await createTestOrg();
    domainId = testId("domain");
    await db.insert(domains).values({ domainId, baseDomain: base });

    [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "10.0.0.1",
            endpoint: "10.0.0.1:51820",
            publicKey: testId("exit-node-key"),
            listenPort: 51820
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });

    const [connected] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "connected",
            type: "newt",
            exitNodeId
        })
        .returning({ siteId: sites.siteId });
    const [neverConnected] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "never connected",
            type: "newt"
        })
        .returning({ siteId: sites.siteId });

    const resource = async (
        fullDomain: string,
        values: Partial<typeof resources.$inferInsert> = {}
    ) => {
        const [row] = await db
            .insert(resources)
            .values({
                orgId,
                niceId: testId("resource"),
                name: fullDomain,
                fullDomain,
                domainId,
                ssl: true,
                ...values
            })
            .returning({ resourceId: resources.resourceId });
        return row.resourceId;
    };
    const target = (resourceId: number, siteId: number, enabled = true) =>
        db.insert(targets).values({
            resourceId,
            siteId,
            ip: "127.0.0.1",
            port: 80,
            enabled
        });

    await resource(host.noTargets);
    await target(
        await resource(host.siteNeverConnected),
        neverConnected.siteId
    );
    await target(await resource(host.routed), connected.siteId);
    await target(await resource(host.disabledTarget), connected.siteId, false);
    await resource(host.noCert);
    await resource(host.expiredCert);
    await resource(host.noSsl, { ssl: false });
    await resource(host.disabled, { enabled: false });
    await resource(host.tcp, { mode: "tcp" });
    await resource(host.underWildcard);
    await resource(host.wildcardResource, { wildcard: true });
    await resource(host.wildcardOwnName);
    await resource(host.twoLevelsUnderWildcard);
    await resource(host.wildcardUnderWildcard, { wildcard: true });
    await resource(host.underStarredWildcard);
    await resource(host.starredResource, { wildcard: true });

    const cert = (
        domain: string,
        expiresAt: number | null,
        wildcard = false
    ) => ({
        domain,
        expiresAt,
        wildcard,
        status: "valid",
        certFile: "cert",
        keyFile: "key",
        createdAt: now,
        updatedAt: now
    });
    const rows = [
        cert(host.noTargets, now + 3600),
        cert(host.siteNeverConnected, null),
        cert(host.routed, now + 3600),
        cert(host.disabledTarget, now + 3600),
        cert(host.expiredCert, now - 3600),
        cert(host.noSsl, now + 3600),
        cert(host.disabled, now + 3600),
        cert(host.tcp, now + 3600),
        cert(wildcardBase, now + 3600, true),
        cert(`*.starred.${base}`, now + 3600, true)
    ];
    certDomains.push(...rows.map((r) => r.domain));
    await db.insert(certificates).values(rows);
});

after(async () => {
    await db
        .delete(certificates)
        .where(inArray(certificates.domain, certDomains));
    if (orgId) await deleteTestOrg(orgId);
    if (domainId)
        await db.delete(domains).where(eq(domains.domainId, domainId));
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
});

async function parked(): Promise<Set<string>> {
    const all = await queryParkedCertDomains();
    return new Set(
        all.filter((d) => d.endsWith(base) || d.endsWith(wildcardBase))
    );
}

test("includes resources with a certificate that no exit node routes", async () => {
    const found = await parked();
    assert.equal(found.has(host.noTargets), true);
    assert.equal(found.has(host.siteNeverConnected), true);
    assert.equal(found.has(host.disabledTarget), true);
});

test("includes hosts covered by a wildcard certificate", async () => {
    const found = await parked();
    assert.equal(found.has(host.underWildcard), true);
    assert.equal(found.has(host.wildcardResource), true);
});

test("a wildcard certificate covers its base and one level below", async () => {
    const found = await parked();
    assert.equal(found.has(host.wildcardOwnName), true);
    assert.equal(found.has(host.twoLevelsUnderWildcard), false);
    assert.equal(found.has(host.wildcardUnderWildcard), false);
});

test("finds wildcard certificates stored with a leading star", async () => {
    const found = await parked();
    assert.equal(found.has(host.underStarredWildcard), true);
    assert.equal(found.has(host.starredResource), true);
});

test("a certificate that expires drops its host on the next read", async () => {
    assert.equal((await parked()).has(host.siteNeverConnected), true);
    await db
        .update(certificates)
        .set({ expiresAt: now - 1 })
        .where(eq(certificates.domain, host.siteNeverConnected));
    assert.equal((await parked()).has(host.siteNeverConnected), false);
    await db
        .update(certificates)
        .set({ expiresAt: null })
        .where(eq(certificates.domain, host.siteNeverConnected));
    assert.equal((await parked()).has(host.siteNeverConnected), true);
});

test("leaves out resources an exit node already routes", async () => {
    assert.equal((await parked()).has(host.routed), false);
});

test("leaves out resources without a valid certificate", async () => {
    const found = await parked();
    assert.equal(found.has(host.noCert), false);
    assert.equal(found.has(host.expiredCert), false);
});

test("leaves out resources that need no certificate", async () => {
    const found = await parked();
    assert.equal(found.has(host.noSsl), false);
    assert.equal(found.has(host.disabled), false);
    assert.equal(found.has(host.tcp), false);
});

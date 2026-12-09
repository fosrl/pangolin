import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { clients, db, sites } from "@server/db";
import { eq, inArray } from "drizzle-orm";
import cache from "#dynamic/lib/cache";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import {
    flushHolePunchesToDb,
    getClientLastHolePunch,
    getSiteLastHolePunch,
    recordClientHolePunch,
    recordSiteHolePunch
} from "./holePunchAccumulator";

let orgId: string;
let siteIds: number[] = [];
let clientIds: number[] = [];

before(async () => {
    orgId = await createTestOrg();
    const insertedSites = await db
        .insert(sites)
        .values(
            [1, 2].map((n) => ({
                orgId,
                niceId: testId(`site${n}`),
                name: `site ${n}`,
                type: "newt",
                lastHolePunch: 100
            }))
        )
        .returning({ siteId: sites.siteId });
    siteIds = insertedSites.map((s) => s.siteId);

    const insertedClients = await db
        .insert(clients)
        .values(
            [1, 2].map((n) => ({
                orgId,
                niceId: testId(`client${n}`),
                name: `client ${n}`,
                subnet: `100.90.128.${n}/32`,
                type: "olm",
                lastHolePunch: 100
            }))
        )
        .returning({ clientId: clients.clientId });
    clientIds = insertedClients.map((c) => c.clientId);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("a recorded hole punch is visible before it reaches the database", async () => {
    await recordSiteHolePunch(siteIds[0], 1_700_000_001);
    await recordClientHolePunch(clientIds[0], 1_700_000_002);

    assert.equal(await getSiteLastHolePunch(siteIds[0], 100), 1_700_000_001);
    assert.equal(
        await getClientLastHolePunch(clientIds[0], 100),
        1_700_000_002
    );
});

test("the database value wins when it is newer than the recorded one", async () => {
    await recordSiteHolePunch(siteIds[1], 500);
    assert.equal(await getSiteLastHolePunch(siteIds[1], 900), 900);
});

test("flushing writes each row's own timestamp in one batch", async () => {
    await recordSiteHolePunch(siteIds[0], 1_700_000_010);
    await recordSiteHolePunch(siteIds[1], 1_700_000_020);
    await recordClientHolePunch(clientIds[0], 1_700_000_030);
    await recordClientHolePunch(clientIds[1], 1_700_000_040);

    await flushHolePunchesToDb();

    const siteRows = await db
        .select({ siteId: sites.siteId, lastHolePunch: sites.lastHolePunch })
        .from(sites)
        .where(inArray(sites.siteId, siteIds));
    assert.deepEqual(
        new Map(siteRows.map((r) => [r.siteId, r.lastHolePunch])),
        new Map([
            [siteIds[0], 1_700_000_010],
            [siteIds[1], 1_700_000_020]
        ])
    );

    const clientRows = await db
        .select({
            clientId: clients.clientId,
            lastHolePunch: clients.lastHolePunch
        })
        .from(clients)
        .where(inArray(clients.clientId, clientIds));
    assert.deepEqual(
        new Map(clientRows.map((r) => [r.clientId, r.lastHolePunch])),
        new Map([
            [clientIds[0], 1_700_000_030],
            [clientIds[1], 1_700_000_040]
        ])
    );
});

async function withSharedCacheDown(fn: () => Promise<void>): Promise<void> {
    const original = cache.isSharedBackendDown;
    cache.isSharedBackendDown = () => true;
    try {
        await fn();
    } finally {
        cache.isSharedBackendDown = original;
    }
}

test("with Redis down a hole punch is written to the database right away", async () => {
    await withSharedCacheDown(async () => {
        await recordSiteHolePunch(siteIds[0], 1_700_000_100);
        await recordClientHolePunch(clientIds[0], 1_700_000_200);
    });

    const [site] = await db
        .select({ lastHolePunch: sites.lastHolePunch })
        .from(sites)
        .where(eq(sites.siteId, siteIds[0]));
    assert.equal(site.lastHolePunch, 1_700_000_100);

    const [client] = await db
        .select({ lastHolePunch: clients.lastHolePunch })
        .from(clients)
        .where(eq(clients.clientId, clientIds[0]));
    assert.equal(client.lastHolePunch, 1_700_000_200);
});

test("with Redis down the read comes from the database, not node memory", async () => {
    // Queued in this node's memory and cache while Redis was "up".
    await recordSiteHolePunch(siteIds[1], 1_700_000_900);
    await recordClientHolePunch(clientIds[1], 1_700_000_900);

    await db
        .update(sites)
        .set({ lastHolePunch: 1_700_000_300 })
        .where(eq(sites.siteId, siteIds[1]));
    await db
        .update(clients)
        .set({ lastHolePunch: 1_700_000_300 })
        .where(eq(clients.clientId, clientIds[1]));

    await withSharedCacheDown(async () => {
        assert.equal(
            await getSiteLastHolePunch(siteIds[1], null),
            1_700_000_300
        );
        assert.equal(
            await getClientLastHolePunch(clientIds[1], null),
            1_700_000_300
        );
    });
});

test("a direct write is not overwritten by an older queued value", async () => {
    await recordSiteHolePunch(siteIds[0], 1_700_001_000);
    await withSharedCacheDown(async () => {
        await recordSiteHolePunch(siteIds[0], 1_700_001_005);
    });

    await flushHolePunchesToDb();

    const [site] = await db
        .select({ lastHolePunch: sites.lastHolePunch })
        .from(sites)
        .where(eq(sites.siteId, siteIds[0]));
    assert.equal(site.lastHolePunch, 1_700_001_005);
});

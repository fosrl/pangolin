import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { db, resources, sites, targets } from "@server/db";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { readTargetRows } from "./targetRows";
import { readRowsIfChanged } from "@server/lib/changedRead";

// The rows a node keeps between reads must always equal a plain read. On
// Postgres this covers the queries that only send changes; on SQLite both
// sides are the same query.

const columns = {
    targetId: targets.targetId,
    priority: targets.priority,
    ip: targets.ip,
    port: targets.port,
    enabled: targets.enabled,
    resourceName: resources.name,
    headers: resources.requestHeaders,
    siteOnline: sites.online,
    subnet: sites.exitNodeSubnet
};

let orgId: string;
let siteId: number;
let resourceId: number;

const select = (fields: any, onlyTargets?: SQL): any =>
    db
        .select(fields)
        .from(sites)
        .innerJoin(targets, eq(targets.siteId, sites.siteId))
        .innerJoin(resources, eq(resources.resourceId, targets.resourceId))
        .where(and(onlyTargets, eq(sites.siteId, siteId)));

const addTarget = (ip: string, priority: number) =>
    db.insert(targets).values({ resourceId, siteId, ip, port: 80, priority });

const comparable = (rows: any[]) =>
    rows.map(({ rowHash: _rowHash, ...row }) => ({ ...row }));

async function assertSameAsPlainRead(rowCount: number) {
    const kept = await readTargetRows(orgId, columns, select, true);
    const plain = await select(columns).orderBy(
        desc(targets.priority),
        targets.targetId
    );
    assert.equal(plain.length, rowCount);
    assert.deepEqual(comparable(kept), comparable(plain));

    const conditional = await readRowsIfChanged(
        orgId,
        db,
        columns,
        select,
        targets.targetId as unknown as SQL
    );
    assert.deepEqual(
        conditional.map((row) => ({ ...row })),
        comparable(await select(columns).orderBy(targets.targetId))
    );
}

before(async () => {
    orgId = await createTestOrg();
    [{ siteId }] = await db
        .insert(sites)
        .values({ orgId, niceId: testId("site"), name: "s", type: "newt" })
        .returning({ siteId: sites.siteId });
    [{ resourceId }] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name: `quote " comma , colon : ünï`
        })
        .returning({ resourceId: resources.resourceId });
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("kept rows follow every kind of change", async () => {
    await assertSameAsPlainRead(0);

    await addTarget("10.0.0.1", 100);
    await addTarget("10.0.0.2", 200);
    await addTarget("10.0.0.3", 100);
    await assertSameAsPlainRead(3);
    await assertSameAsPlainRead(3);

    // one target
    await db
        .update(targets)
        .set({ priority: 300 })
        .where(and(eq(targets.siteId, siteId), eq(targets.ip, "10.0.0.3")));
    await assertSameAsPlainRead(3);

    // a joined row, which changes every target
    await db
        .update(sites)
        .set({ online: true, exitNodeSubnet: "100.89.137.0/30" })
        .where(eq(sites.siteId, siteId));
    await assertSameAsPlainRead(3);
    await db
        .update(resources)
        .set({ requestHeaders: '[{"name":"x","value":"a\\nb"}]' })
        .where(eq(resources.resourceId, resourceId));
    await assertSameAsPlainRead(3);

    await db
        .delete(targets)
        .where(and(eq(targets.siteId, siteId), eq(targets.ip, "10.0.0.2")));
    await addTarget("10.0.0.4", 1);
    await assertSameAsPlainRead(3);
});

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    logsDb,
    newts,
    resources,
    sites,
    statusHistory,
    targetHealthCheck,
    targets,
    type Newt
} from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { handleHealthcheckStatusMessage } from "./handleHealthcheckStatusMessage";

let orgId: string;
let siteId: number;
let newt: Newt;

before(async () => {
    orgId = await createTestOrg();
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: testId("site"),
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
    siteId = site.siteId;
    [newt] = await db
        .insert(newts)
        .values({
            newtId: testId("newt"),
            secretHash: "unused",
            dateCreated: new Date().toISOString(),
            siteId
        })
        .returning();
});

after(async () => {
    if (newt) await db.delete(newts).where(eq(newts.newtId, newt.newtId));
    if (orgId) {
        await logsDb
            .delete(statusHistory)
            .where(eq(statusHistory.orgId, orgId));
        await deleteTestOrg(orgId);
    }
});

// A resource with `count` healthy targets, each with its own health check
async function createHealthyResource(count: number) {
    const [resource] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name: testId("resource"),
            health: "healthy"
        })
        .returning({ resourceId: resources.resourceId });

    const healthCheckIds: number[] = [];
    for (let i = 0; i < count; i++) {
        const [target] = await db
            .insert(targets)
            .values({
                resourceId: resource.resourceId,
                siteId,
                ip: "127.0.0.1",
                port: 8000 + i
            })
            .returning({ targetId: targets.targetId });
        const [healthCheck] = await db
            .insert(targetHealthCheck)
            .values({
                orgId,
                siteId,
                targetId: target.targetId,
                name: testId("hc"),
                hcEnabled: true,
                hcHealth: "healthy"
            })
            .returning({ id: targetHealthCheck.targetHealthCheckId });
        healthCheckIds.push(healthCheck.id);
    }
    return { resourceId: resource.resourceId, healthCheckIds };
}

async function report(healthCheckId: number, status: string) {
    await handleHealthcheckStatusMessage({
        client: newt,
        message: {
            type: "newt/healthcheck/status",
            data: { targets: { [healthCheckId]: { status } } }
        }
    } as any);
}

test("a changed health check updates the check, its resource and the history", async () => {
    const { resourceId, healthCheckIds } = await createHealthyResource(1);

    await report(healthCheckIds[0], "unhealthy");

    const [healthCheck] = await db
        .select({ hcHealth: targetHealthCheck.hcHealth })
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetHealthCheckId, healthCheckIds[0]));
    assert.equal(healthCheck.hcHealth, "unhealthy");

    const [resource] = await db
        .select({ health: resources.health })
        .from(resources)
        .where(eq(resources.resourceId, resourceId));
    assert.equal(resource.health, "unhealthy");

    const history = await logsDb
        .select({ status: statusHistory.status })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, "health_check"),
                eq(statusHistory.entityId, healthCheckIds[0])
            )
        );
    assert.deepEqual(history, [{ status: "unhealthy" }]);
});

// Queries on db or logsDb inside a transaction need a second connection from
// the pool. When enough messages arrive at once, every connection is held by a
// transaction waiting for another one.
test("alerts do not query the pool while a transaction is open", async (t) => {
    const { healthCheckIds } = await createHealthyResource(3);

    let openTransactions = 0;
    const transaction = db.transaction.bind(db);
    t.mock.method(db, "transaction", async (...args: any[]) => {
        openTransactions++;
        try {
            return await (transaction as any)(...args);
        } finally {
            openTransactions--;
        }
    });

    const insert = logsDb.insert.bind(logsDb);
    const openDuringInsert: number[] = [];
    t.mock.method(logsDb, "insert", (table: any) => {
        openDuringInsert.push(openTransactions);
        return insert(table);
    });

    await Promise.all(healthCheckIds.map((id) => report(id, "unhealthy")));

    assert.ok(openDuringInsert.length >= healthCheckIds.length);
    assert.ok(openDuringInsert.every((open) => open === 0));

    const updated = await db
        .select({ hcHealth: targetHealthCheck.hcHealth })
        .from(targetHealthCheck)
        .where(inArray(targetHealthCheck.targetHealthCheckId, healthCheckIds));
    assert.ok(updated.every((row) => row.hcHealth === "unhealthy"));
});

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    logsDb,
    sites,
    statusHistory,
    targetHealthCheck
} from "@server/db";
import { and, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import {
    alertTransaction,
    fireSiteOfflineAlert,
    fireSiteOnlineAlert
} from "@server/lib/alerts";

let orgId: string;

before(async () => {
    orgId = await createTestOrg();
});

after(async () => {
    if (orgId) {
        await logsDb
            .delete(statusHistory)
            .where(eq(statusHistory.orgId, orgId));
        await deleteTestOrg(orgId);
    }
});

async function createSiteWithCheck() {
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "site",
            type: "newt",
            online: true
        })
        .returning({ siteId: sites.siteId });
    const [check] = await db
        .insert(targetHealthCheck)
        .values({
            orgId,
            siteId: site.siteId,
            hcEnabled: true,
            hcHealth: "healthy"
        })
        .returning({ id: targetHealthCheck.targetHealthCheckId });
    return { siteId: site.siteId, checkId: check.id };
}

async function history(entityType: string, entityId: number) {
    const rows = await logsDb
        .select({ status: statusHistory.status })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, entityType),
                eq(statusHistory.entityId, entityId)
            )
        );
    return rows.map((row) => row.status);
}

test("a site going offline only records history once it has committed", async () => {
    const { siteId, checkId } = await createSiteWithCheck();

    await alertTransaction(async (tx) => {
        await fireSiteOfflineAlert(orgId, siteId, "site", undefined, tx);
        assert.deepEqual(await history("site", siteId), []);
        assert.deepEqual(await history("health_check", checkId), []);
    });

    assert.deepEqual(await history("site", siteId), ["offline"]);
    assert.deepEqual(await history("health_check", checkId), ["unhealthy"]);
    const [check] = await db
        .select({ health: targetHealthCheck.hcHealth })
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetHealthCheckId, checkId));
    assert.equal(check.health, "unhealthy");
});

test("nothing is recorded when the transaction fails", async () => {
    const { siteId, checkId } = await createSiteWithCheck();

    await assert.rejects(
        alertTransaction(async (tx) => {
            await fireSiteOfflineAlert(orgId, siteId, "site", undefined, tx);
            throw new Error("rolled back");
        }),
        /rolled back/
    );

    assert.deepEqual(await history("site", siteId), []);
    assert.deepEqual(await history("health_check", checkId), []);
});

test("the online status is still recorded when its first write gets no connection", async (t) => {
    const { siteId } = await createSiteWithCheck();
    const insert = t.mock.method(logsDb, "insert");
    insert.mock.mockImplementationOnce(() => {
        throw Object.assign(new Error("Failed query: insert ..."), {
            cause: new Error("timeout exceeded when trying to connect")
        });
    });

    await fireSiteOnlineAlert(orgId, siteId, "site");

    assert.deepEqual(await history("site", siteId), ["online"]);
});

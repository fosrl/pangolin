import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db, logsDb, sites, statusHistory } from "@server/db";
import { and, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getLatestStatus } from "@server/lib/statusHistory";
import { confirmSiteOffline } from "./siteDisconnectGrace";

let orgId: string;

before(async () => {
    orgId = await createTestOrg();
});

after(async () => {
    await logsDb.delete(statusHistory).where(eq(statusHistory.orgId, orgId));
    await deleteTestOrg(orgId);
});

async function createSite(online: boolean, lastPing: number | null) {
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: testId("site"),
            type: "newt",
            online,
            lastPing
        })
        .returning({ siteId: sites.siteId });
    return site.siteId;
}

async function recordStatus(siteId: number, status: string, timestamp: number) {
    await logsDb.insert(statusHistory).values({
        entityType: "site",
        entityId: siteId,
        orgId,
        status,
        timestamp
    });
}

async function siteStatusRows(siteId: number) {
    return logsDb
        .select({ status: statusHistory.status })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, "site"),
                eq(statusHistory.entityId, siteId)
            )
        );
}

test("getLatestStatus returns the most recent status", async () => {
    const siteId = await createSite(true, null);
    assert.equal(await getLatestStatus("site", siteId), null);

    await recordStatus(siteId, "offline", 1000);
    await recordStatus(siteId, "online", 2000);
    assert.equal(await getLatestStatus("site", siteId), "online");
});

test("a site still offline after the grace period alerts", async () => {
    const now = Math.floor(Date.now() / 1000);
    const siteId = await createSite(false, now - 60);
    await recordStatus(siteId, "online", now - 600);

    await confirmSiteOffline(siteId, testId("newt"), now);

    assert.equal(await getLatestStatus("site", siteId), "offline");
});

test("a site back online before the grace period ends does not alert", async () => {
    const now = Math.floor(Date.now() / 1000);
    const siteId = await createSite(true, now);
    await recordStatus(siteId, "online", now - 600);

    await confirmSiteOffline(siteId, testId("newt"), now - 30);

    assert.deepEqual(await siteStatusRows(siteId), [{ status: "online" }]);
});

test("a site that pinged since the disconnect does not alert", async () => {
    const now = Math.floor(Date.now() / 1000);
    const siteId = await createSite(false, now);
    await recordStatus(siteId, "online", now - 600);

    await confirmSiteOffline(siteId, testId("newt"), now - 30);

    assert.deepEqual(await siteStatusRows(siteId), [{ status: "online" }]);
});

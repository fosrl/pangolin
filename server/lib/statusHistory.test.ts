import { computeBuckets, getBatchedStatusHistory } from "./statusHistory";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { logsDb, statusHistory } from "@server/db";
import { inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";

function event(id: number, timestamp: number, status: string) {
    return {
        entityType: "resource",
        entityId: 1,
        orgId: "org",
        status,
        timestamp,
        id
    };
}

// Regression test for https://github.com/fosrl/pangolin/issues/3994
test("computeBuckets same-second ordering", () => {
    // Two days ago the resource went unhealthy and recovered within the same
    // second. The database may return the two rows in either order.
    const nowSec = Math.floor(Date.now() / 1000);
    const flap = nowSec - 2 * 86400;
    const unhealthy = event(1, flap, "unhealthy");
    const healthy = event(2, flap, "healthy");

    for (const events of [
        [unhealthy, healthy],
        [healthy, unhealthy]
    ]) {
        const { buckets, totalDowntime } = computeBuckets(
            events,
            5,
            "healthy",
            0
        );
        const order = events.map((e) => e.id).join(",");
        assert.equal(
            totalDowntime,
            0,
            `No downtime when the later event is healthy (rows ${order})`
        );
        assert.equal(
            buckets.at(-1)!.status,
            "good",
            `Today should be good (rows ${order})`
        );
    }
});

// GHSA-35r6 / GHSA-7mr9: the batched routes check access to the org in the
// URL, so they must not return history that belongs to another org.
test("getBatchedStatusHistory only reads the given org's rows", async () => {
    const victimOrg = await createTestOrg();
    const attackerOrg = await createTestOrg();
    after(async () => {
        await logsDb
            .delete(statusHistory)
            .where(inArray(statusHistory.orgId, [victimOrg, attackerOrg]));
        await deleteTestOrg(victimOrg);
        await deleteTestOrg(attackerOrg);
    });

    const siteId = 2_000_000_000 + Math.floor(Math.random() * 100_000_000);
    const nowSec = Math.floor(Date.now() / 1000);
    await logsDb.insert(statusHistory).values([
        {
            entityType: "site",
            entityId: siteId,
            orgId: victimOrg,
            status: "online",
            timestamp: nowSec - 10 * 86400
        },
        {
            entityType: "site",
            entityId: siteId,
            orgId: victimOrg,
            status: "offline",
            timestamp: nowSec - 3600
        }
    ]);

    const own = await getBatchedStatusHistory(victimOrg, "site", [siteId], 7);
    assert.notEqual(own[siteId].days.at(-1)!.status, "no_data");
    assert.ok(own[siteId].totalDowntimeSeconds > 0);

    const other = await getBatchedStatusHistory(
        attackerOrg,
        "site",
        [siteId],
        7
    );
    assert.equal(other[siteId].totalDowntimeSeconds, 0);
    assert.ok(other[siteId].days.every((d) => d.status === "no_data"));
});

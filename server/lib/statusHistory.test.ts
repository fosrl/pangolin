import {
    computeBuckets,
    getBatchedStatusHistory,
    overallUptimePercent
} from "./statusHistory";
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

test("uptime counts only the time a status was known", () => {
    const nowSec = Math.floor(Date.now() / 1000);

    // nothing recorded: no observed time, every day no_data
    const empty = computeBuckets([], 30, null, 0);
    assert.equal(empty.observedSeconds, 0);
    assert.ok(empty.buckets.every((b) => b.status === "no_data"));

    // first seen online 3 days ago, then offline for an hour 2 days ago:
    // uptime is over those ~3 days, not over the 30-day window
    const online = nowSec - 3 * 86400;
    const down = nowSec - 2 * 86400;
    const { totalDowntime, observedSeconds, buckets } = computeBuckets(
        [
            event(1, online, "online"),
            event(2, down, "offline"),
            event(3, down + 3600, "online")
        ],
        30,
        null,
        0
    );
    assert.equal(totalDowntime, 3600);
    assert.ok(observedSeconds <= 3 * 86400 + 1);
    assert.ok(observedSeconds >= 3 * 86400 - 1);
    const pct = overallUptimePercent(totalDowntime, observedSeconds);
    assert.ok(pct > 98 && pct < 99, `uptime ${pct}`);
    // the days before the first event stay no_data
    assert.equal(buckets[0].status, "no_data");

    // time spent "unknown" is not counted as up
    const unknown = computeBuckets(
        [event(1, nowSec - 7200, "unknown"), event(2, nowSec - 3600, "online")],
        1,
        null,
        0
    );
    assert.ok(Math.abs(unknown.observedSeconds - 3600) <= 1);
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

test("getBatchedStatusHistory takes each entity's last status before the window", async () => {
    const orgId = await createTestOrg();
    after(async () => {
        await logsDb
            .delete(statusHistory)
            .where(inArray(statusHistory.orgId, [orgId]));
        await deleteTestOrg(orgId);
    });

    const base = 2_100_000_000 + Math.floor(Math.random() * 40_000_000);
    const [down, up, none] = [base, base + 1, base + 2];
    const old = Math.floor(Date.now() / 1000) - 30 * 86400;
    const row = (entityId: number, status: string, timestamp: number) => ({
        entityType: "resource",
        entityId,
        orgId,
        status,
        timestamp
    });
    await logsDb.insert(statusHistory).values([
        row(down, "healthy", old - 60),
        row(down, "unhealthy", old),
        // same second: the row written last wins
        row(up, "unhealthy", old),
        row(up, "healthy", old)
    ]);

    const result = await getBatchedStatusHistory(
        orgId,
        "resource",
        [down, up, none],
        7
    );
    assert.ok(result[down].days.every((d) => d.totalDowntimeSeconds > 0));
    assert.equal(result[up].totalDowntimeSeconds, 0);
    assert.ok(result[up].days.every((d) => d.status === "good"));
    assert.ok(result[none].days.every((d) => d.status === "no_data"));
});

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq, lt } from "drizzle-orm";
import { db, orgs, requestAuditLog } from "@server/db";
import { deleteInBatches } from "@server/lib/batchedDelete";
import { testId } from "@test/db";

const orgId = testId("batch-delete-org");
const createdIds: number[] = [];

test("setup: create org for FK", async () => {
    await db.insert(orgs).values({ orgId, name: orgId });
});

after(async () => {
    if (createdIds.length > 0) {
        const { inArray } = await import("drizzle-orm");
        await db
            .delete(requestAuditLog)
            .where(inArray(requestAuditLog.id, createdIds));
    }
});

function row(ts: number) {
    return {
        timestamp: ts,
        orgId,
        action: true,
        reason: 1
    };
}

test("deleteInBatches removes all matching rows across batches", async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = now - 30 * 86400;
    const fresh = now;

    // 7 expired rows (> 2 batches of 3) + 1 fresh row that must survive
    for (let i = 0; i < 7; i++) {
        const [r] = await db
            .insert(requestAuditLog)
            .values(row(old + i))
            .returning({ id: requestAuditLog.id });
        createdIds.push(r.id);
    }
    const [keep] = await db
        .insert(requestAuditLog)
        .values(row(fresh))
        .returning({ id: requestAuditLog.id });
    createdIds.push(keep.id);

    const deleted = await deleteInBatches(
        db as never,
        requestAuditLog,
        requestAuditLog.id,
        lt(requestAuditLog.timestamp, now - 86400),
        3
    );
    assert.equal(deleted, 7);

    const remaining = await db
        .select({ id: requestAuditLog.id })
        .from(requestAuditLog)
        .where(eq(requestAuditLog.id, keep.id));
    assert.equal(remaining.length, 1, "fresh row must survive");

    const expiredLeft = await db
        .select({ id: requestAuditLog.id })
        .from(requestAuditLog)
        .where(lt(requestAuditLog.timestamp, now - 86400));
    assert.equal(expiredLeft.length, 0, "all expired rows deleted");
});

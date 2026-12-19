import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, users } from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { runInTransaction } from "@server/lib/runInTransaction";
import { testId } from "@test/db";

// Rows created by these tests, cleaned up in after() in case a broken
// rollback leaves the rolled-back row behind.
const createdUserIds: string[] = [];

after(async () => {
    if (createdUserIds.length > 0) {
        await db.delete(users).where(inArray(users.userId, createdUserIds));
    }
});

function testUserValues(userId: string) {
    return {
        userId,
        email: `${userId}@example.com`,
        username: `${userId}@example.com`,
        type: "internal",
        dateCreated: "2000-01-01T00:00:00.000Z",
        serverAdmin: false,
        emailVerified: true
    };
}

test("runInTransaction commits the callback's writes on success", async () => {
    const userId = testId("tx-commit-user");
    createdUserIds.push(userId);

    await runInTransaction(async (trx) => {
        await trx.insert(users).values(testUserValues(userId));
    });

    const rows = await db.select().from(users).where(eq(users.userId, userId));
    assert.equal(rows.length, 1);
});

test("runInTransaction rolls back the callback's writes when it throws", async () => {
    const userId = testId("tx-rollback-user");
    createdUserIds.push(userId);

    await assert.rejects(
        runInTransaction(async (trx) => {
            await trx.insert(users).values(testUserValues(userId));
            throw new Error("boom");
        }),
        /boom/
    );

    const rows = await db.select().from(users).where(eq(users.userId, userId));
    assert.equal(rows.length, 0);
});

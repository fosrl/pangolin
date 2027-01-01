import { after, test } from "node:test";
import assert from "node:assert/strict";
import { DB_TYPE, db, users } from "@server/db";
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

    await runInTransaction((trx) => {
        (trx as any).insert(users).values(testUserValues(userId)).run();
    });

    const rows = await db.select().from(users).where(eq(users.userId, userId));
    assert.equal(rows.length, 1);
});

test("runInTransaction rolls back the callback's writes when it throws", async () => {
    const userId = testId("tx-rollback-user");
    const bystanderId = testId("tx-bystander-user");
    createdUserIds.push(userId, bystanderId);

    await db.insert(users).values(testUserValues(bystanderId));

    assert.throws(
        () =>
            runInTransaction((trx) => {
                (trx as any).insert(users).values(testUserValues(userId)).run();
                throw new Error("boom");
            }),
        /boom/
    );

    const rows = await db
        .select()
        .from(users)
        .where(inArray(users.userId, [userId, bystanderId]));
    assert.deepEqual(
        rows.map((r) => r.userId),
        [bystanderId]
    );
});

test("SQLite rejects async transaction callbacks", async () => {
    if (DB_TYPE !== "sqlite") return;

    assert.throws(
        () =>
            runInTransaction(async (trx) => {
                await (trx as any)
                    .insert(users)
                    .values(testUserValues(testId("tx-async-user")));
            }),
        /must be synchronous/
    );
});

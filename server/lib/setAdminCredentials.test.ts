import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, sessions, users } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import { hashPassword, verifyPassword } from "@server/auth/password";
import {
    applyServerAdminCredentials,
    setServerAdminCredentials
} from "@server/lib/setAdminCredentials";
import { testId } from "@test/db";

// Rows created by these tests, cleaned up in after(). The dev database may
// contain a real server admin, so every test admin gets an old dateCreated
// to be the canonical (oldest) internal server admin for its scenario.
const createdUserIds: string[] = [];

async function insertUser(values: {
    email: string;
    serverAdmin?: boolean;
    dateCreated: string;
    password?: string;
}): Promise<string> {
    const userId = testId("user");
    createdUserIds.push(userId);
    await db.insert(users).values({
        userId,
        email: values.email,
        username: values.email,
        type: "internal",
        passwordHash: values.password
            ? await hashPassword(values.password)
            : null,
        dateCreated: values.dateCreated,
        serverAdmin: values.serverAdmin ?? false,
        emailVerified: true
    });
    return userId;
}

async function getUser(userId: string) {
    const [row] = await db
        .select()
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1);
    return row;
}

after(async () => {
    if (createdUserIds.length === 0) {
        return;
    }
    await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
    await db.delete(users).where(inArray(users.userId, createdUserIds));
});

test("updates the oldest server admin and leaves other admins unchanged", async () => {
    const oldestId = await insertUser({
        email: `${testId("oldest")}@example.com`,
        serverAdmin: true,
        dateCreated: "2000-01-01T00:00:00.000Z",
        password: "OldPassword1!"
    });
    const newerId = await insertUser({
        email: `${testId("newer")}@example.com`,
        serverAdmin: true,
        dateCreated: "2000-01-02T00:00:00.000Z",
        password: "OtherPassword1!"
    });

    const newEmail = `${testId("updated")}@example.com`;
    const result = await setServerAdminCredentials(newEmail, "NewPassword1!");

    assert.equal(result.action, "updated");
    assert.equal(result.userId, oldestId);
    assert.equal(result.passwordChanged, true);
    assert.equal(result.emailChanged, true);
    assert.equal(result.multipleAdminsFound, true);

    const updated = await getUser(oldestId);
    assert.equal(updated.email, newEmail);
    assert.equal(updated.username, newEmail);
    assert.equal(
        await verifyPassword("NewPassword1!", updated.passwordHash!),
        true
    );

    const untouched = await getUser(newerId);
    assert.equal(untouched.email?.includes("newer"), true);
    assert.equal(
        await verifyPassword("OtherPassword1!", untouched.passwordHash!),
        true
    );
});

test("refuses an email already owned by a different user", async () => {
    const adminId = await insertUser({
        email: `${testId("admin")}@example.com`,
        serverAdmin: true,
        dateCreated: "1999-12-31T00:00:00.000Z",
        password: "OldPassword1!"
    });
    const targetEmail = `${testId("taken")}@example.com`;
    await insertUser({
        email: targetEmail,
        dateCreated: "2001-01-01T00:00:00.000Z",
        password: "OtherPassword1!"
    });

    const before = await getUser(adminId);
    await assert.rejects(
        setServerAdminCredentials(targetEmail, "NewPassword1!"),
        /already exists/
    );
    const afterRow = await getUser(adminId);
    assert.equal(afterRow.email, before.email);
});

test("invalidates sessions only when the password changes", async () => {
    const email = `${testId("sessions")}@example.com`;
    const adminId = await insertUser({
        email,
        serverAdmin: true,
        dateCreated: "1999-01-01T00:00:00.000Z",
        password: "OldPassword1!"
    });

    const insertSession = async () => {
        const sessionId = testId("session");
        await db.insert(sessions).values({
            sessionId,
            userId: adminId,
            expiresAt: Date.now() + 60_000
        });
        return sessionId;
    };

    await insertSession();
    const changed = await setServerAdminCredentials(email, "ChangedPassword1!");
    assert.equal(changed.passwordChanged, true);
    assert.equal(
        (await db.select().from(sessions).where(eq(sessions.userId, adminId)))
            .length,
        0
    );

    const sessionId = await insertSession();
    const unchanged = await setServerAdminCredentials(
        email,
        "ChangedPassword1!"
    );
    assert.equal(unchanged.passwordChanged, false);
    assert.equal(unchanged.emailChanged, false);
    const remaining = await db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, adminId));
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].sessionId, sessionId);
});

test("creating the admin does not demote server admins from an IdP", async () => {
    // The dev database may hold a real internal admin, which would send the
    // call down the update path. Run in a transaction that always rolls back:
    // demote internal admins inside it so the create path is the one taken.
    const rollback = new Error("rollback");
    const ssoId = testId("sso-admin");
    const email = `${testId("created")}@example.com`;
    let created: Awaited<ReturnType<typeof applyServerAdminCredentials>>;
    let ssoAfter: { serverAdmin: boolean } | undefined;
    let newAfter: { serverAdmin: boolean; type: string } | undefined;

    await assert.rejects(
        db.transaction(async (trx) => {
            await trx
                .update(users)
                .set({ serverAdmin: false })
                .where(
                    and(eq(users.serverAdmin, true), eq(users.type, "internal"))
                );
            await trx.insert(users).values({
                userId: ssoId,
                email: `${ssoId}@example.com`,
                username: `${ssoId}@example.com`,
                type: "oidc",
                dateCreated: "2000-01-01T00:00:00.000Z",
                serverAdmin: true,
                emailVerified: true
            });

            created = await applyServerAdminCredentials(
                trx,
                email,
                "NewPassword1!",
                await hashPassword("NewPassword1!")
            );

            [ssoAfter] = await trx
                .select({ serverAdmin: users.serverAdmin })
                .from(users)
                .where(eq(users.userId, ssoId));
            [newAfter] = await trx
                .select({ serverAdmin: users.serverAdmin, type: users.type })
                .from(users)
                .where(eq(users.userId, created.result.userId));
            throw rollback;
        }),
        rollback
    );

    assert.equal(created!.result.action, "created");
    assert.equal(ssoAfter?.serverAdmin, true);
    assert.deepEqual(newAfter, { serverAdmin: true, type: "internal" });
    assert.equal(await getUser(ssoId), undefined);
});

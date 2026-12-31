import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, mfaChallenges, sessions, users } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import { hashPassword, verifyPassword } from "@server/auth/password";
import { createMfaChallenge } from "@server/auth/mfa";
import { setServerAdminCredentials } from "@server/lib/setAdminCredentials";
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

test("invalidates sessions and open two-factor steps only when the password changes", async () => {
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

    const openChallenges = () =>
        db.$count(mfaChallenges, eq(mfaChallenges.userId, adminId));

    await insertSession();
    await createMfaChallenge(adminId, "login");
    const changed = await setServerAdminCredentials(email, "ChangedPassword1!");
    assert.equal(changed.passwordChanged, true);
    assert.equal(
        (await db.select().from(sessions).where(eq(sessions.userId, adminId)))
            .length,
        0
    );
    assert.equal(await openChallenges(), 0);

    const sessionId = await insertSession();
    await createMfaChallenge(adminId, "login");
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
    assert.equal(await openChallenges(), 1);
});

test("creating the admin does not demote server admins from an IdP", async () => {
    // The dev database may hold a real internal admin, which would send the
    // call down the update path. Demote internal admins for the duration of
    // the test and put them back in finally. A transaction that rolls back
    // can't do this: drizzle's better-sqlite3 driver doesn't await an async
    // transaction callback, so nothing would be rolled back.
    const ssoId = testId("sso-admin");
    createdUserIds.push(ssoId);
    const email = `${testId("created")}@example.com`;

    const internalAdmins = await db
        .select({ userId: users.userId })
        .from(users)
        .where(and(eq(users.serverAdmin, true), eq(users.type, "internal")));
    const internalAdminIds = internalAdmins.map((row) => row.userId);

    let created: Awaited<ReturnType<typeof setServerAdminCredentials>>;
    let ssoAfter: { serverAdmin: boolean } | undefined;
    let newAfter: { serverAdmin: boolean; type: string } | undefined;

    try {
        if (internalAdminIds.length > 0) {
            await db
                .update(users)
                .set({ serverAdmin: false })
                .where(inArray(users.userId, internalAdminIds));
        }
        await db.insert(users).values({
            userId: ssoId,
            email: `${ssoId}@example.com`,
            username: `${ssoId}@example.com`,
            type: "oidc",
            dateCreated: "2000-01-01T00:00:00.000Z",
            serverAdmin: true,
            emailVerified: true
        });

        created = await setServerAdminCredentials(email, "NewPassword1!");
        createdUserIds.push(created.userId);

        ssoAfter = await getUser(ssoId);
        newAfter = await getUser(created.userId);
    } finally {
        if (internalAdminIds.length > 0) {
            await db
                .update(users)
                .set({ serverAdmin: true })
                .where(inArray(users.userId, internalAdminIds));
        }
    }

    assert.equal(created!.action, "created");
    assert.equal(ssoAfter?.serverAdmin, true);
    assert.equal(newAfter?.serverAdmin, true);
    assert.equal(newAfter?.type, "internal");
});

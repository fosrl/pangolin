import { DB_TYPE, db, users } from "@server/db";
import type { Transaction } from "@server/db";
import { eq } from "drizzle-orm";
import moment from "moment";
import {
    hashPassword,
    verifyPassword,
    verifyPasswordSync
} from "@server/auth/password";
import {
    deleteMfaChallenges,
    deleteMfaChallengesSync
} from "@server/auth/resetMfa";
import { generateId, invalidateAllSessions } from "@server/auth/sessions/app";
import { runInTransaction } from "@server/lib/runInTransaction";
import { UserType } from "@server/types/UserTypes";

export type SetServerAdminCredentialsResult = {
    action: "created" | "updated";
    userId: string;
    passwordChanged: boolean;
    emailChanged: boolean;
    /** True when more than one internal server admin row existed. */
    multipleAdminsFound: boolean;
};

type Outcome = {
    result: SetServerAdminCredentialsResult;
    userIdToInvalidate?: string;
};

/**
 * Sets the server admin credentials (used by `pangctl set-admin-credentials`).
 *
 * If an internal server admin already exists, the oldest one (deterministic
 * by dateCreated) is updated in place; any additional server admins are left
 * untouched. If none exists, one is created. Server admins that sign in
 * through an IdP are never demoted. Refuses to reuse an email or username
 * that belongs to a different user, which would otherwise create ambiguous
 * duplicate identities (login resolves by email/username).
 */
export async function setServerAdminCredentials(
    rawEmail: string,
    password: string
): Promise<SetServerAdminCredentialsResult> {
    const email = rawEmail.trim().toLowerCase();
    const passwordHash = await hashPassword(password);

    // On SQLite the transaction callback must be synchronous so BEGIN is not
    // held across awaits on the single shared connection (see #4362, #4375).
    const outcome = await runInTransaction((trx) =>
        DB_TYPE === "sqlite"
            ? applyServerAdminCredentialsSync(
                  trx,
                  email,
                  password,
                  passwordHash
              )
            : applyServerAdminCredentials(trx, email, password, passwordHash)
    );

    if (outcome.userIdToInvalidate) {
        await invalidateAllSessions(outcome.userIdToInvalidate);
    }

    return outcome.result;
}

/**
 * The body of the transaction in `setServerAdminCredentials`. `email` must
 * already be trimmed and lowercased.
 */
export async function applyServerAdminCredentials(
    trx: Transaction,
    email: string,
    password: string,
    passwordHash: string
): Promise<Outcome> {
    const existingAdmins = await trx
        .select()
        .from(users)
        .where(eq(users.serverAdmin, true))
        .orderBy(users.dateCreated);

    const existing = existingAdmins.find(
        (user) => user.type === UserType.Internal
    );

    // Refuse to hand the canonical admin an identity another user owns.
    const [collision] = await trx
        .select({ userId: users.userId })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
    if (collision && collision.userId !== existing?.userId) {
        throw new Error(`A user with the email ${email} already exists`);
    }

    if (existing) {
        const passwordChanged = existing.passwordHash
            ? !(await verifyPassword(password, existing.passwordHash))
            : true;
        const emailChanged = existing.email !== email;

        if (passwordChanged) {
            await trx
                .update(users)
                .set({ passwordHash })
                .where(eq(users.userId, existing.userId));
            await deleteMfaChallenges(existing.userId, trx);
        }

        if (emailChanged) {
            await trx
                .update(users)
                .set({ email, username: email })
                .where(eq(users.userId, existing.userId));
        }

        return {
            result: {
                action: "updated",
                userId: existing.userId,
                passwordChanged,
                emailChanged,
                multipleAdminsFound: existingAdmins.length > 1
            },
            userIdToInvalidate: passwordChanged ? existing.userId : undefined
        };
    }

    // No internal server admin exists, so there is nothing internal to
    // demote. Server admins from an IdP are left as they are.
    const userId = generateId(15);
    await trx.insert(users).values({
        userId,
        email,
        type: UserType.Internal,
        username: email,
        passwordHash,
        dateCreated: moment().toISOString(),
        serverAdmin: true,
        emailVerified: true,
        lastPasswordChange: new Date().getTime(),
        securityKeyMfaEnabled: true
    });

    return {
        result: {
            action: "created",
            userId,
            passwordChanged: true,
            emailChanged: false,
            multipleAdminsFound: false
        }
    };
}

/**
 * Synchronous SQLite variant of `applyServerAdminCredentials`. Drizzle's
 * better-sqlite3 query builders expose `.all()` / `.get()` / `.run()` which
 * execute immediately without yielding to the event loop, and Argon2 has a
 * synchronous verifier. `trx` is typed loosely because the shared
 * `Transaction` type follows the build's database driver; this function is
 * only called when `DB_TYPE === "sqlite"`.
 */
function applyServerAdminCredentialsSync(
    trx: Transaction,
    email: string,
    password: string,
    passwordHash: string
): Outcome {
    const s = trx as any;

    const existingAdmins = s
        .select()
        .from(users)
        .where(eq(users.serverAdmin, true))
        .orderBy(users.dateCreated)
        .all();
    const existing = existingAdmins.find(
        (user: any) => user.type === UserType.Internal
    );

    const [collision] = s
        .select({ userId: users.userId })
        .from(users)
        .where(eq(users.email, email))
        .limit(1)
        .all();
    if (collision && collision.userId !== existing?.userId) {
        throw new Error(`A user with the email ${email} already exists`);
    }

    if (existing) {
        const passwordChanged = existing.passwordHash
            ? !verifyPasswordSync(password, existing.passwordHash)
            : true;
        const emailChanged = existing.email !== email;

        if (passwordChanged) {
            s.update(users)
                .set({ passwordHash })
                .where(eq(users.userId, existing.userId))
                .run();
            deleteMfaChallengesSync(existing.userId, s);
        }

        if (emailChanged) {
            s.update(users)
                .set({ email, username: email })
                .where(eq(users.userId, existing.userId))
                .run();
        }

        return {
            result: {
                action: "updated",
                userId: existing.userId,
                passwordChanged,
                emailChanged,
                multipleAdminsFound: existingAdmins.length > 1
            },
            userIdToInvalidate: passwordChanged ? existing.userId : undefined
        };
    }

    const userId = generateId(15);
    s.insert(users)
        .values({
            userId,
            email,
            type: UserType.Internal,
            username: email,
            passwordHash,
            dateCreated: moment().toISOString(),
            serverAdmin: true,
            emailVerified: true,
            lastPasswordChange: new Date().getTime(),
            securityKeyMfaEnabled: true
        })
        .run();

    return {
        result: {
            action: "created",
            userId,
            passwordChanged: true,
            emailChanged: false,
            multipleAdminsFound: false
        }
    };
}

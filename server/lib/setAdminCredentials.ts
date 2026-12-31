import { db, users } from "@server/db";
import type { Transaction } from "@server/db";
import { eq } from "drizzle-orm";
import moment from "moment";
import { hashPassword, verifyPassword } from "@server/auth/password";
import { deleteMfaChallenges } from "@server/auth/resetMfa";
import { generateId, invalidateAllSessions } from "@server/auth/sessions/app";
import { UserType } from "@server/types/UserTypes";

export type SetServerAdminCredentialsResult = {
    action: "created" | "updated";
    userId: string;
    passwordChanged: boolean;
    emailChanged: boolean;
    /** True when more than one internal server admin row existed. */
    multipleAdminsFound: boolean;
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

    let outcome:
        Awaited<ReturnType<typeof applyServerAdminCredentials>> | undefined;

    await db.transaction(async (trx) => {
        outcome = await applyServerAdminCredentials(
            trx,
            email,
            password,
            passwordHash
        );
    });

    if (outcome!.userIdToInvalidate) {
        await invalidateAllSessions(outcome!.userIdToInvalidate);
    }

    return outcome!.result;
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
): Promise<{
    result: SetServerAdminCredentialsResult;
    userIdToInvalidate?: string;
}> {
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

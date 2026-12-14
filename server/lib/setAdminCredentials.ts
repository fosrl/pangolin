import { db, users } from "@server/db";
import { eq } from "drizzle-orm";
import moment from "moment";
import { hashPassword, verifyPassword } from "@server/auth/password";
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
 * untouched. If none exists, one is created. Refuses to reuse an email or
 * username that belongs to a different user, which would otherwise create
 * ambiguous duplicate identities (login resolves by email/username).
 */
export async function setServerAdminCredentials(
    rawEmail: string,
    password: string
): Promise<SetServerAdminCredentialsResult> {
    const email = rawEmail.trim().toLowerCase();
    const passwordHash = await hashPassword(password);

    let result: SetServerAdminCredentialsResult | undefined;
    let userIdToInvalidate: string | undefined;

    await db.transaction(async (trx) => {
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
                userIdToInvalidate = existing.userId;
            }

            if (emailChanged) {
                await trx
                    .update(users)
                    .set({ email, username: email })
                    .where(eq(users.userId, existing.userId));
            }

            result = {
                action: "updated",
                userId: existing.userId,
                passwordChanged,
                emailChanged,
                multipleAdminsFound: existingAdmins.length > 1
            };
        } else {
            await trx.update(users).set({ serverAdmin: false });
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
                lastPasswordChange: new Date().getTime()
            });

            result = {
                action: "created",
                userId,
                passwordChanged: true,
                emailChanged: false,
                multipleAdminsFound: false
            };
        }
    });

    if (userIdToInvalidate) {
        await invalidateAllSessions(userIdToInvalidate);
    }

    return result!;
}

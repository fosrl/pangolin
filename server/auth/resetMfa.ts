import {
    db,
    mfaChallenges,
    securityKeys,
    twoFactorBackupCodes,
    users,
    type Transaction
} from "@server/db";
import { eq } from "drizzle-orm";

/**
 * Drops the user's open two-factor steps. Call it when their password changes
 * or their second factors are reset: a token stands for a password that was
 * accepted before that, and would otherwise still finish the login.
 */
export async function deleteMfaChallenges(
    userId: string,
    trx: Transaction | typeof db = db
): Promise<void> {
    await trx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
}

/** Synchronous SQLite variant for callers inside a sync transaction. */
export function deleteMfaChallengesSync(userId: string, trx: any): void {
    trx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId)).run();
}

/**
 * Turns off every second factor, for an admin helping a user who lost theirs.
 * Security keys stay registered and can still be used instead of the
 * password, they are just no longer asked for after it.
 */
export async function resetMfa(userId: string): Promise<void> {
    await db.transaction(async (trx) => {
        const [key] = await trx
            .select({ credentialId: securityKeys.credentialId })
            .from(securityKeys)
            .where(eq(securityKeys.userId, userId))
            .limit(1);
        await trx
            .update(users)
            .set({
                twoFactorSetupRequested: false,
                twoFactorEnabled: false,
                twoFactorSecret: null,
                // without a key it isn't in effect yet, so leave the choice
                // for the first key alone
                ...(key ? { securityKeyMfaEnabled: false } : {})
            })
            .where(eq(users.userId, userId));
        await trx
            .delete(twoFactorBackupCodes)
            .where(eq(twoFactorBackupCodes.userId, userId));
        await deleteMfaChallenges(userId, trx);
    });
}

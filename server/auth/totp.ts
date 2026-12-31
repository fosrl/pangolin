import { db, primaryDb, twoFactorBackupCodes } from "@server/db";
import { eq } from "drizzle-orm";
import { decodeHex } from "oslo/encoding";
import { TOTPController } from "oslo/otp";
import { verifyPassword } from "./password";

export async function verifyTotpCode(
    code: string,
    secret: string
): Promise<boolean> {
    return await new TOTPController().verify(code, decodeHex(secret));
}

/** Checks a backup code and uses it up. */
export async function verifyBackUpCode(
    code: string,
    userId: string
): Promise<boolean> {
    const allHashed = await primaryDb
        .select()
        .from(twoFactorBackupCodes)
        .where(eq(twoFactorBackupCodes.userId, userId));

    for (const hashedCode of allHashed) {
        if (await verifyPassword(code, hashedCode.codeHash)) {
            // only one of two concurrent requests gets the row back
            const deleted = await db
                .delete(twoFactorBackupCodes)
                .where(eq(twoFactorBackupCodes.codeId, hashedCode.codeId))
                .returning({ codeId: twoFactorBackupCodes.codeId });
            return deleted.length > 0;
        }
    }
    return false;
}

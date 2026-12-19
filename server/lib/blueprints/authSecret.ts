import { verifyPassword } from "@server/auth/password";

/**
 * Whether a stored auth secret has to be replaced to match the blueprint.
 *
 * Resource sessions reference the password and pincode rows, and the foreign
 * keys cascade on delete. Replacing a row therefore ends every session opened
 * with it, so a blueprint that still carries the same value must leave the row
 * alone instead of deleting and re-inserting it on every apply.
 */
export async function authSecretChanged(
    value: string | undefined,
    storedHash: string | undefined
): Promise<boolean> {
    if (!value) {
        return storedHash !== undefined;
    }
    if (!storedHash) {
        return true;
    }
    try {
        return !(await verifyPassword(value, storedHash));
    } catch {
        // A hash that cannot be read is treated as changed, so the row is
        // rewritten from the blueprint instead of failing the whole apply.
        return true;
    }
}

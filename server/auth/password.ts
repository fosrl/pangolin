import { hash, verify, verifySync } from "@node-rs/argon2";

const ARGON2_OPTIONS = {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1
};

export async function verifyPassword(
    password: string,
    hash: string
): Promise<boolean> {
    return verify(hash, password, ARGON2_OPTIONS);
}

/** Synchronous verification for callers that must not yield inside a transaction. */
export function verifyPasswordSync(password: string, hash: string): boolean {
    return verifySync(hash, password, ARGON2_OPTIONS);
}

export async function hashPassword(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
}

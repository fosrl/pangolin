import { encodeHexLowerCase } from "@oslojs/encoding";
import { sha256 } from "@oslojs/crypto/sha2";
import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { alphabet, generateRandomString } from "oslo/crypto";
import {
    db,
    mfaChallenges,
    primaryDb,
    twoFactorBackupCodes,
    users,
    type MfaChallenge,
    type Session,
    type User
} from "@server/db";
import { and, count, eq, gt, isNotNull, lt, sql, sum } from "drizzle-orm";
import { z } from "zod";
import logger from "@server/logger";
import { hashPassword } from "@server/auth/password";
import { verifyBackUpCode, verifyTotpCode } from "@server/auth/totp";
import { generateSessionToken } from "@server/auth/sessions/app";
import {
    getUserSecurityKeys,
    parseTransports,
    rpID,
    verifySecurityKeyAssertion
} from "@server/auth/webauthn";

/**
 * Second factors for internal users.
 *
 * A route that needs one calls `checkMfa` after it has accepted the first
 * factor. When the request carries no second factor yet, it returns a token
 * for an `mfaChallenges` row plus the methods the user can pick from. The
 * client calls the route again with the token and a code, or a credential for
 * the WebAuthn challenge it got with that token.
 *
 * The token stands for "the first factor was accepted", so it is bound to the
 * user and to one purpose, expires quickly and works once.
 */

export type MfaMethod = "totp" | "securityKey" | "backupCode";
export type MfaPurpose = MfaChallenge["purpose"];
type FirstFactor = MfaChallenge["firstFactor"];

type MfaUser = Pick<
    User,
    "userId" | "twoFactorEnabled" | "twoFactorSecret" | "securityKeyMfaEnabled"
>;

export type MfaRequiredResponse = {
    codeRequested: true;
    mfaToken: string;
    mfaMethods: MfaMethod[];
};

/** The fields a route takes to pass a second factor. */
export const mfaInputShape = {
    // from an authenticator app, or a backup code
    code: z.string().optional(),
    mfaToken: z.string().optional(),
    // a WebAuthn assertion for the challenge behind mfaToken
    mfaCredential: z.any().optional()
};

export type MfaInput = {
    code?: string;
    mfaToken?: string;
    mfaCredential?: any;
};

export type MfaResult =
    | { status: "passed"; method: MfaMethod | null }
    | { status: "required"; data: MfaRequiredResponse }
    | { status: "failed"; message: string };

const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS_PER_CHALLENGE = 5;
// across all of a user's open challenges, so asking for new ones doesn't buy
// more guesses
const MAX_ATTEMPTS_PER_USER = 15;

const EXPIRED_MESSAGE =
    "This verification request has expired or had too many attempts. Please start over.";
const INCORRECT_MESSAGE = "The two-factor code you entered is incorrect";

export function hashMfaToken(token: string): string {
    return encodeHexLowerCase(sha256(new TextEncoder().encode(token)));
}

/** The methods the user has turned on. */
async function getActiveMethods(user: MfaUser): Promise<MfaMethod[]> {
    const methods: MfaMethod[] = [];
    if (
        user.securityKeyMfaEnabled &&
        (await getUserSecurityKeys(user.userId)).length > 0
    ) {
        methods.push("securityKey");
    }
    if (user.twoFactorEnabled) {
        methods.push("totp");
    }
    return methods;
}

/**
 * Which second factors to ask for. An empty `active` means none is needed.
 * `offered` adds backup codes, if there are any left.
 */
export async function getMfaMethods(
    user: MfaUser,
    firstFactor: FirstFactor = "password"
): Promise<{ active: MfaMethod[]; offered: MfaMethod[] }> {
    const active = (await getActiveMethods(user)).filter(
        // the key was already the first factor
        (method) => method !== "securityKey" || firstFactor !== "passkey"
    );
    if (active.length === 0) {
        return { active, offered: [] };
    }

    const offered = [...active];
    if ((await countBackupCodes(user.userId)) > 0) {
        offered.push("backupCode");
    }
    return { active, offered };
}

/**
 * Whether the user has a second factor that satisfies an org's two-factor
 * requirement. Matches `strongMfaCondition`.
 */
export async function hasStrongMfa(
    user: Pick<User, "userId" | "twoFactorEnabled" | "securityKeyMfaEnabled">
): Promise<boolean> {
    return (
        user.twoFactorEnabled ||
        (user.securityKeyMfaEnabled &&
            (await getUserSecurityKeys(user.userId)).length > 0)
    );
}

/**
 * Whether an org's two-factor requirement is met: by the user's settings, or
 * by this session having been opened with a passkey that verified the user.
 */
export async function meetsTwoFactorRequirement(
    user: Pick<User, "userId" | "twoFactorEnabled" | "securityKeyMfaEnabled">,
    session: Pick<Session, "mfaMethod">
): Promise<boolean> {
    return session.mfaMethod === "passkey" || (await hasStrongMfa(user));
}

export async function createMfaChallenge(
    userId: string,
    purpose: MfaPurpose,
    firstFactor: FirstFactor = "password"
): Promise<string> {
    const token = generateSessionToken();
    await db.insert(mfaChallenges).values({
        challengeId: hashMfaToken(token),
        userId,
        purpose,
        firstFactor,
        expiresAt: Date.now() + CHALLENGE_TTL_MS
    });
    return token;
}

/** The open challenge behind a token and its user, or null. */
export async function getMfaChallenge(
    token: string
): Promise<{ challenge: MfaChallenge; user: User } | null> {
    const [row] = await primaryDb
        .select({ challenge: mfaChallenges, user: users })
        .from(mfaChallenges)
        .innerJoin(users, eq(users.userId, mfaChallenges.userId))
        .where(
            and(
                eq(mfaChallenges.challengeId, hashMfaToken(token)),
                gt(mfaChallenges.expiresAt, Date.now())
            )
        )
        .limit(1);
    return row ?? null;
}

export async function deleteExpiredMfaChallenges(): Promise<void> {
    await db
        .delete(mfaChallenges)
        .where(lt(mfaChallenges.expiresAt, Date.now()));
}

/** Counts an attempt against the challenge. Null when it can't be used. */
async function claimAttempt(
    token: string,
    userId: string,
    purpose: MfaPurpose
): Promise<MfaChallenge | null> {
    const now = Date.now();
    const [{ attempts }] = await primaryDb
        .select({ attempts: sum(mfaChallenges.attempts).mapWith(Number) })
        .from(mfaChallenges)
        .where(
            and(
                eq(mfaChallenges.userId, userId),
                gt(mfaChallenges.expiresAt, now)
            )
        );
    if ((attempts ?? 0) >= MAX_ATTEMPTS_PER_USER) {
        return null;
    }

    const [challenge] = await db
        .update(mfaChallenges)
        .set({ attempts: sql`${mfaChallenges.attempts} + 1` })
        .where(
            and(
                eq(mfaChallenges.challengeId, hashMfaToken(token)),
                eq(mfaChallenges.userId, userId),
                eq(mfaChallenges.purpose, purpose),
                gt(mfaChallenges.expiresAt, now),
                lt(mfaChallenges.attempts, MAX_ATTEMPTS_PER_CHALLENGE)
            )
        )
        .returning();
    return challenge ?? null;
}

/** Uses the challenge up. False when another request got there first. */
async function consumeChallenge(challengeId: string): Promise<boolean> {
    const deleted = await db
        .delete(mfaChallenges)
        .where(eq(mfaChallenges.challengeId, challengeId))
        .returning({ challengeId: mfaChallenges.challengeId });
    return deleted.length > 0;
}

/**
 * Asks for or checks the user's second factor. Call it only once the first
 * factor has been accepted.
 */
export async function checkMfa(
    user: MfaUser,
    input: MfaInput,
    purpose: MfaPurpose,
    firstFactor: FirstFactor = "password"
): Promise<MfaResult> {
    const { active, offered } = await getMfaMethods(user, firstFactor);
    if (active.length === 0) {
        return { status: "passed", method: null };
    }

    if (!input.code && !input.mfaCredential) {
        return {
            status: "required",
            data: {
                codeRequested: true,
                mfaToken: await createMfaChallenge(
                    user.userId,
                    purpose,
                    firstFactor
                ),
                mfaMethods: offered
            }
        };
    }

    let challenge: MfaChallenge | null = null;
    if (input.mfaToken) {
        challenge = await claimAttempt(input.mfaToken, user.userId, purpose);
        if (!challenge) {
            return { status: "failed", message: EXPIRED_MESSAGE };
        }
    }

    let method: MfaMethod | null = null;
    let message = INCORRECT_MESSAGE;
    if (input.mfaCredential) {
        message = "Your security key could not be verified";
        if (
            challenge?.webauthnChallenge &&
            offered.includes("securityKey") &&
            (await verifyMfaCredential(
                user.userId,
                input.mfaCredential,
                challenge.webauthnChallenge
            ))
        ) {
            method = "securityKey";
        }
    } else {
        method = await matchCode(user, input.code!, offered);
    }

    if (!method) {
        return { status: "failed", message };
    }
    if (challenge && !(await consumeChallenge(challenge.challengeId))) {
        return { status: "failed", message: EXPIRED_MESSAGE };
    }
    return { status: "passed", method };
}

async function verifyMfaCredential(
    userId: string,
    credential: any,
    expectedChallenge: string
): Promise<boolean> {
    const key = (await getUserSecurityKeys(userId)).find(
        (k) => k.credentialId === credential?.id
    );
    if (!key) {
        return false;
    }
    try {
        const { verified } = await verifySecurityKeyAssertion(
            credential,
            key,
            expectedChallenge
        );
        return verified;
    } catch (e) {
        // the library throws on a malformed or mismatched response
        logger.debug("Security key verification failed", e);
        return false;
    }
}

async function matchCode(
    user: MfaUser,
    code: string,
    offered: MfaMethod[]
): Promise<MfaMethod | null> {
    // backup codes always contain a letter
    if (!/^\d+$/.test(code)) {
        return (await verifyBackUpCode(code, user.userId))
            ? "backupCode"
            : null;
    }
    if (
        offered.includes("totp") &&
        user.twoFactorSecret &&
        (await verifyTotpCode(code, user.twoFactorSecret))
    ) {
        return "totp";
    }
    // codes made before every one had to contain a letter
    return (await verifyBackUpCode(code, user.userId)) ? "backupCode" : null;
}

/** Starts a WebAuthn assertion for a challenge. */
export async function startMfaSecurityKey(challenge: MfaChallenge) {
    const keys = await getUserSecurityKeys(challenge.userId);
    const options = await generateAuthenticationOptions({
        rpID,
        allowCredentials: keys.map((key) => ({
            id: key.credentialId,
            transports: parseTransports(key.transports)
        })),
        // the first factor already stands for the user, so having the key is
        // enough and there is no need to ask for its PIN
        userVerification: "discouraged"
    });
    await db
        .update(mfaChallenges)
        .set({ webauthnChallenge: options.challenge })
        .where(eq(mfaChallenges.challengeId, challenge.challengeId));
    return options;
}

export async function countBackupCodes(userId: string): Promise<number> {
    const [row] = await primaryDb
        .select({ count: count() })
        .from(twoFactorBackupCodes)
        .where(eq(twoFactorBackupCodes.userId, userId));
    return row.count;
}

/** 6 characters like the other codes, with at least one letter in each. */
export function generateBackupCodes(): string[] {
    const codes = new Set<string>();
    while (codes.size < 10) {
        const code = generateRandomString(6, alphabet("0-9", "A-Z", "a-z"));
        if (/[a-z]/i.test(code)) {
            codes.add(code);
        }
    }
    return [...codes];
}

/** Replaces the user's backup codes and returns the new ones. */
export async function regenerateBackupCodes(userId: string): Promise<string[]> {
    const codes = generateBackupCodes();
    const hashes = await Promise.all(codes.map((code) => hashPassword(code)));
    await db.transaction(async (trx) => {
        await trx
            .delete(twoFactorBackupCodes)
            .where(eq(twoFactorBackupCodes.userId, userId));
        await trx
            .insert(twoFactorBackupCodes)
            .values(hashes.map((codeHash) => ({ userId, codeHash })));
    });
    return codes;
}

/**
 * Call after a second factor was turned on. Returns backup codes to show when
 * it is the user's first one, and drops an authenticator app secret that was requested
 * but never confirmed: it may have been requested with the password alone.
 */
export async function onMfaMethodAdded(
    userId: string
): Promise<string[] | undefined> {
    await db
        .update(users)
        .set({ twoFactorSecret: null })
        .where(
            and(
                eq(users.userId, userId),
                eq(users.twoFactorEnabled, false),
                isNotNull(users.twoFactorSecret)
            )
        );
    const [user] = await primaryDb
        .select()
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1);
    // Codes from before the first method are leftovers the user may not have
    // anymore: older versions kept them when two-factor was turned off.
    const isFirst = user && (await getActiveMethods(user)).length <= 1;
    if (!isFirst && (await countBackupCodes(userId)) > 0) {
        return undefined;
    }
    return await regenerateBackupCodes(userId);
}

/** Call after a second factor was removed: codes back up nothing by themselves. */
export async function onMfaMethodRemoved(userId: string): Promise<void> {
    const [user] = await primaryDb
        .select()
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1);
    if (user && (await getActiveMethods(user)).length === 0) {
        await db
            .delete(twoFactorBackupCodes)
            .where(eq(twoFactorBackupCodes.userId, userId));
    }
}

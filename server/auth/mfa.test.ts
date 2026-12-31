import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    createHash,
    generateKeyPairSync,
    sign,
    type KeyObject
} from "node:crypto";
import { eq } from "drizzle-orm";
import { TOTPController } from "oslo/otp";
import { decodeHex } from "oslo/encoding";
import {
    db,
    mfaChallenges,
    securityKeys,
    twoFactorBackupCodes,
    users,
    type User
} from "@server/db";
import { testId } from "@test/db";
import { hashPassword } from "./password";
import {
    checkMfa,
    createMfaChallenge,
    generateBackupCodes,
    getMfaChallenge,
    getMfaMethods,
    hashMfaToken,
    meetsTwoFactorRequirement,
    onMfaMethodAdded,
    onMfaMethodRemoved,
    regenerateBackupCodes,
    startMfaSecurityKey
} from "./mfa";
import { strongMfaColumn, strongMfaCondition } from "./mfaColumns";
import { resetMfa } from "./resetMfa";
import { rpID, rpOrigin } from "./webauthn";

const userId = testId("mfa-user");
const secret = "31323334353637383930313233343536373839ab";

async function setUser(values: Partial<User> = {}): Promise<User> {
    const [user] = await db
        .update(users)
        .set({
            twoFactorEnabled: false,
            twoFactorSecret: null,
            twoFactorSetupRequested: false,
            securityKeyMfaEnabled: false,
            ...values
        })
        .where(eq(users.userId, userId))
        .returning();
    return user;
}

const totp = () => new TOTPController().generate(decodeHex(secret));

// ---- a software security key ----

/** The COSE encoding of a P-256 public key. */
function coseKey(publicKey: KeyObject): Buffer {
    const { x, y } = publicKey.export({ format: "jwk" });
    return Buffer.concat([
        Buffer.from("a5010203262001215820", "hex"),
        Buffer.from(x!, "base64url"),
        Buffer.from("225820", "hex"),
        Buffer.from(y!, "base64url")
    ]);
}

async function addKey(owner = userId) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
        namedCurve: "P-256"
    });
    const credentialId = Buffer.from(testId("key")).toString("base64url");
    await db.insert(securityKeys).values({
        credentialId,
        userId: owner,
        publicKey: coseKey(publicKey).toString("base64url"),
        signCount: 0,
        name: "test",
        lastUsed: new Date().toISOString(),
        dateCreated: new Date().toISOString()
    });
    return (challenge: string) => {
        const clientData = Buffer.from(
            JSON.stringify({
                type: "webauthn.get",
                challenge,
                origin: rpOrigin,
                crossOrigin: false
            })
        );
        const sha = (data: Buffer | string) =>
            createHash("sha256").update(data).digest();
        // user present, not verified; counter 0
        const authData = Buffer.concat([
            sha(rpID),
            Buffer.from("0100000000", "hex")
        ]);
        return {
            id: credentialId,
            rawId: credentialId,
            type: "public-key",
            clientExtensionResults: {},
            response: {
                clientDataJSON: clientData.toString("base64url"),
                authenticatorData: authData.toString("base64url"),
                signature: sign(
                    "sha256",
                    Buffer.concat([authData, sha(clientData)]),
                    privateKey
                ).toString("base64url")
            }
        };
    };
}

async function requireMfa(
    user: User,
    purpose: Parameters<typeof checkMfa>[2] = "login"
) {
    const result = await checkMfa(user, {}, purpose);
    assert.equal(result.status, "required");
    return (result as Extract<typeof result, { status: "required" }>).data;
}

before(async () => {
    await db.insert(users).values({
        userId,
        username: userId,
        email: `${userId}@example.com`,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
});

beforeEach(async () => {
    await db.delete(securityKeys).where(eq(securityKeys.userId, userId));
    await db.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
    await db
        .delete(twoFactorBackupCodes)
        .where(eq(twoFactorBackupCodes.userId, userId));
});

after(async () => {
    // keys, challenges and codes cascade
    await db.delete(users).where(eq(users.userId, userId));
});

describe("which second factors are asked for", () => {
    test("a registered key isn't asked for until the user opts in", async () => {
        await addKey();
        assert.deepEqual(await checkMfa(await setUser(), {}, "login"), {
            status: "passed",
            method: null
        });
        const data = await requireMfa(
            await setUser({ securityKeyMfaEnabled: true })
        );
        assert.deepEqual(data.mfaMethods, ["securityKey"]);
    });

    test("opting in without a key asks for nothing", async () => {
        const user = await setUser({ securityKeyMfaEnabled: true });
        assert.equal((await checkMfa(user, {}, "login")).status, "passed");
    });

    test("a key used as the first factor isn't offered as the second", async () => {
        await addKey();
        const user = await setUser({
            securityKeyMfaEnabled: true,
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        assert.deepEqual((await getMfaMethods(user, "passkey")).active, [
            "totp"
        ]);
    });
});

describe("passing a second factor", () => {
    test("an authenticator code works with and without a token", async () => {
        const user = await setUser({
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        const { mfaToken } = await requireMfa(user);
        const code = await totp();
        const passed = { status: "passed", method: "totp" };
        assert.deepEqual(
            await checkMfa(user, { code, mfaToken }, "login"),
            passed
        );
        assert.deepEqual(await checkMfa(user, { code }, "login"), passed);
        // the token was used up
        assert.equal(
            (await checkMfa(user, { code, mfaToken }, "login")).status,
            "failed"
        );
    });

    test("a token only works for its own purpose and user", async () => {
        const user = await setUser({
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        const { mfaToken } = await requireMfa(user, "resetPassword");
        const code = await totp();
        assert.equal(
            (await checkMfa(user, { code, mfaToken }, "login")).status,
            "failed"
        );
        assert.equal(
            (
                await checkMfa(
                    { ...user, userId: testId("other") },
                    { code, mfaToken },
                    "resetPassword"
                )
            ).status,
            "failed"
        );
    });

    test("a challenge stops accepting codes after too many wrong ones", async () => {
        const user = await setUser({
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        const { mfaToken } = await requireMfa(user);
        for (let i = 0; i < 5; i++) {
            await checkMfa(user, { code: "wrong!", mfaToken }, "login");
        }
        assert.equal(
            (await checkMfa(user, { code: await totp(), mfaToken }, "login"))
                .status,
            "failed"
        );
    });

    test("an expired token can't be used", async () => {
        const user = await setUser({
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        const { mfaToken } = await requireMfa(user);
        await db
            .update(mfaChallenges)
            .set({ expiresAt: Date.now() - 1 })
            .where(eq(mfaChallenges.challengeId, hashMfaToken(mfaToken)));
        assert.equal(await getMfaChallenge(mfaToken), null);
        assert.equal(
            (await checkMfa(user, { code: await totp(), mfaToken }, "login"))
                .status,
            "failed"
        );
    });

    test("a security key signs the challenge behind the token", async () => {
        const answer = await addKey();
        const user = await setUser({ securityKeyMfaEnabled: true });
        const { mfaToken } = await requireMfa(user);
        const found = await getMfaChallenge(mfaToken);
        const { challenge } = await startMfaSecurityKey(found!.challenge);

        const wrong = answer(
            Buffer.from("something else").toString("base64url")
        );
        assert.equal(
            (await checkMfa(user, { mfaCredential: wrong, mfaToken }, "login"))
                .status,
            "failed"
        );
        assert.deepEqual(
            await checkMfa(
                user,
                { mfaCredential: answer(challenge), mfaToken },
                "login"
            ),
            { status: "passed", method: "securityKey" }
        );
    });

    test("another user's key is refused", async () => {
        const otherId = testId("mfa-other");
        await db.insert(users).values({
            userId: otherId,
            username: otherId,
            type: "internal",
            dateCreated: new Date().toISOString()
        });
        try {
            await addKey();
            const answer = await addKey(otherId);
            const user = await setUser({ securityKeyMfaEnabled: true });
            const { mfaToken } = await requireMfa(user);
            const found = await getMfaChallenge(mfaToken);
            const { challenge } = await startMfaSecurityKey(found!.challenge);
            assert.equal(
                (
                    await checkMfa(
                        user,
                        { mfaCredential: answer(challenge), mfaToken },
                        "login"
                    )
                ).status,
                "failed"
            );
        } finally {
            await db.delete(users).where(eq(users.userId, otherId));
        }
    });
});

describe("backup codes", () => {
    test("every code has a letter, so it can't be taken for another kind", () => {
        const codes = generateBackupCodes();
        assert.equal(new Set(codes).size, 10);
        for (const code of codes) assert.match(code, /^(?=.*[a-z])\w{6}$/i);
    });

    test("a code works once, and new codes replace the old", async () => {
        const user = await setUser({
            twoFactorEnabled: true,
            twoFactorSecret: secret
        });
        const [first, second] = await regenerateBackupCodes(userId);
        const passed = { status: "passed", method: "backupCode" };
        assert.deepEqual(
            await checkMfa(user, { code: first }, "login"),
            passed
        );
        assert.equal(
            (await checkMfa(user, { code: first }, "login")).status,
            "failed"
        );
        await regenerateBackupCodes(userId);
        assert.equal(
            (await checkMfa(user, { code: second }, "login")).status,
            "failed"
        );
    });

    test("they are issued with the first method and go with the last", async () => {
        await addKey();
        await setUser({ securityKeyMfaEnabled: true });
        assert.equal((await onMfaMethodAdded(userId))?.length, 10);
        await setUser({ securityKeyMfaEnabled: true, twoFactorEnabled: true });
        assert.equal(await onMfaMethodAdded(userId), undefined);

        await onMfaMethodRemoved(userId);
        const count = () =>
            db.$count(
                twoFactorBackupCodes,
                eq(twoFactorBackupCodes.userId, userId)
            );
        assert.equal(await count(), 10);
        await setUser();
        await onMfaMethodRemoved(userId);
        assert.equal(await count(), 0);
    });

    test("an unconfirmed authenticator secret is dropped with the first method", async () => {
        await addKey();
        await setUser({ securityKeyMfaEnabled: true, twoFactorSecret: secret });
        await onMfaMethodAdded(userId);
        const [user] = await db
            .select()
            .from(users)
            .where(eq(users.userId, userId));
        assert.equal(user.twoFactorSecret, null);
    });
});

describe("an org's two-factor requirement", () => {
    const meets = async (user: User, mfaMethod: "passkey" | null) => {
        const [row] = await db
            .select({ listed: strongMfaColumn })
            .from(users)
            .where(eq(users.userId, userId));
        const matched = await db
            .select({ userId: users.userId })
            .from(users)
            .where(strongMfaCondition);
        // the user lists have to agree with the check
        const byUser = await meetsTwoFactorRequirement(user, {
            mfaMethod: null
        });
        assert.equal(row.listed, byUser);
        assert.equal(
            matched.some((m) => m.userId === userId),
            byUser
        );
        return await meetsTwoFactorRequirement(user, { mfaMethod });
    };

    test("is met by an authenticator app or a key asked for after the password", async () => {
        assert.equal(await meets(await setUser(), null), false);
        assert.equal(
            await meets(await setUser({ twoFactorEnabled: true }), null),
            true
        );
        const optedIn = await setUser({ securityKeyMfaEnabled: true });
        assert.equal(await meets(optedIn, null), false);
        await addKey();
        assert.equal(await meets(optedIn, null), true);
    });

    test("is met by a session opened with a verified passkey", async () => {
        assert.equal(await meets(await setUser(), "passkey"), true);
    });
});

test("an admin reset turns every second factor off and keeps the keys", async () => {
    await addKey();
    await setUser({
        twoFactorEnabled: true,
        twoFactorSecret: secret,
        securityKeyMfaEnabled: true
    });
    await regenerateBackupCodes(userId);
    const token = await createMfaChallenge(userId, "login");
    await resetMfa(userId);
    // or the token alone would finish the login, with nothing left to ask for
    assert.equal(await getMfaChallenge(token), null);

    const [user] = await db
        .select()
        .from(users)
        .where(eq(users.userId, userId));
    assert.equal((await checkMfa(user, {}, "login")).status, "passed");
    assert.equal(
        await db.$count(securityKeys, eq(securityKeys.userId, userId)),
        1
    );
});

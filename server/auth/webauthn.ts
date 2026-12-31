import {
    verifyAuthenticationResponse,
    type AuthenticatorTransport
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { db, primaryDb, securityKeys, type SecurityKey } from "@server/db";
import { eq } from "drizzle-orm";
import config from "@server/lib/config";

// The RP ID is the domain name of the dashboard. Browsers only let pages on
// that host use the keys, so org login domains hand over to the dashboard.
export const rpID = (() => {
    const url = config.getRawConfig().app.dashboard_url
        ? new URL(config.getRawConfig().app.dashboard_url!)
        : undefined;
    // For localhost, we must use 'localhost' without port
    if (url?.hostname === "localhost" || !url) {
        return "localhost";
    }
    return url.hostname;
})();

export const rpName = "Pangolin";
export const rpOrigin = config.getRawConfig().app.dashboard_url || "localhost";

export function parseTransports(
    transports: string | null
): AuthenticatorTransport[] | undefined {
    return transports
        ? (JSON.parse(transports) as AuthenticatorTransport[])
        : undefined;
}

export async function getUserSecurityKeys(
    userId: string
): Promise<SecurityKey[]> {
    return await primaryDb
        .select()
        .from(securityKeys)
        .where(eq(securityKeys.userId, userId));
}

/**
 * Checks a browser's answer to `expectedChallenge` against a registered key
 * and records the use. `userVerified` tells whether the authenticator checked
 * a PIN or biometric, which makes the key two factors by itself.
 */
export async function verifySecurityKeyAssertion(
    credential: any,
    securityKey: SecurityKey,
    expectedChallenge: string
): Promise<{ verified: boolean; userVerified: boolean }> {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse(
        {
            response: credential,
            expectedChallenge,
            expectedOrigin: rpOrigin,
            expectedRPID: rpID,
            credential: {
                id: securityKey.credentialId,
                publicKey: isoBase64URL.toBuffer(securityKey.publicKey),
                counter: securityKey.signCount,
                transports: parseTransports(securityKey.transports)
            },
            requireUserVerification: false
        }
    );

    if (!verified) {
        return { verified: false, userVerified: false };
    }

    await db
        .update(securityKeys)
        .set({
            signCount: authenticationInfo.newCounter,
            lastUsed: new Date().toISOString()
        })
        .where(eq(securityKeys.credentialId, securityKey.credentialId));

    return { verified: true, userVerified: authenticationInfo.userVerified };
}

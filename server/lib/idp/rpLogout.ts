import { db, idpOidcConfig, sessionIdpTokens, users } from "@server/db";
import config from "@server/lib/config";
import { decrypt, encrypt } from "@server/lib/crypto";
import {
    buildEndSessionRedirect,
    postLogoutRedirectUri,
    resolveEndSessionUrl
} from "@server/lib/idp/endSessionUrl";
import logger from "@server/logger";
import { eq } from "drizzle-orm";

/**
 * Keeps the ID token a session logged in with, for `id_token_hint` at logout.
 * Only when the IdP has RP-initiated logout on and an end-session endpoint.
 */
export async function storeSessionIdToken(
    sessionId: string,
    idpId: number,
    idToken: string
): Promise<void> {
    try {
        const [oidcConfig] = await db
            .select()
            .from(idpOidcConfig)
            .where(eq(idpOidcConfig.idpId, idpId))
            .limit(1);
        if (!oidcConfig?.rpLogoutEnabled || !resolveEndSessionUrl(oidcConfig)) {
            return;
        }

        const key = config.getRawConfig().server.secret!;
        await db
            .insert(sessionIdpTokens)
            .values({ sessionId, idpId, idToken: encrypt(idToken, key) });
    } catch (error) {
        // logout then falls back to `client_id` alone
        logger.error("Failed to store the session's ID token", error);
    }
}

/**
 * The IdP end-session URL to send the browser to after logging out, or null
 * when the user's IdP doesn't have RP-initiated logout on. Call before the
 * session is invalidated: its stored ID token goes with it.
 */
export async function getIdpLogoutUrl(
    userId: string,
    sessionId: string
): Promise<string | null> {
    const [row] = await db
        .select({ oidcConfig: idpOidcConfig })
        .from(users)
        .innerJoin(idpOidcConfig, eq(idpOidcConfig.idpId, users.idpId))
        .where(eq(users.userId, userId))
        .limit(1);
    const oidcConfig = row?.oidcConfig;
    if (!oidcConfig?.rpLogoutEnabled) return null;

    const endSessionUrl = resolveEndSessionUrl(oidcConfig);
    if (!endSessionUrl) return null;

    const key = config.getRawConfig().server.secret!;

    const [tokenRow] = await db
        .select({ idToken: sessionIdpTokens.idToken })
        .from(sessionIdpTokens)
        .where(eq(sessionIdpTokens.sessionId, sessionId))
        .limit(1);

    return buildEndSessionRedirect(endSessionUrl, {
        clientId: decrypt(oidcConfig.clientId, key),
        idToken: tokenRow ? decrypt(tokenRow.idToken, key) : null,
        postLogoutRedirectUri: postLogoutRedirectUri(
            config.getRawConfig().app.dashboard_url!
        )
    });
}

/** Forgets every stored ID token of an IdP, when its RP logout is turned off. */
export async function deleteSessionIdTokensForIdp(
    idpId: number
): Promise<void> {
    await db.delete(sessionIdpTokens).where(eq(sessionIdpTokens.idpId, idpId));
}

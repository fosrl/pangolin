import {
    isAssistantToken,
    sweepAssistantTokens,
    verifyAssistantToken
} from "./assistantTokens";
import { randomBytes } from "crypto";
import type { Response } from "express";
import { and, eq, isNull, lt, notExists, or, sql } from "drizzle-orm";
import type {
    AuthorizationParams,
    OAuthServerProvider
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
    OAuthClientInformationFull,
    OAuthTokenRevocationRequest,
    OAuthTokens
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
    InvalidGrantError,
    InvalidScopeError,
    InvalidTargetError,
    InvalidTokenError
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import {
    db,
    mcpOAuthAuthorizationRequests,
    mcpOAuthClients,
    mcpOAuthCodes,
    mcpOAuthGrants,
    mcpOAuthTokens
} from "@server/db";
import {
    ACCESS_TOKEN_TTL_SECONDS,
    AUTHORIZATION_REQUEST_TTL_SECONDS,
    REFRESH_TOKEN_TTL_SECONDS,
    SCOPE_FULL,
    SCOPE_READ,
    SCOPE_SERVER_ADMIN,
    SUPPORTED_SCOPES,
    hashToken,
    isMcpAccessToken,
    newAccessToken,
    newRefreshToken,
    nowSeconds
} from "./tokens";
import logger from "@server/logger";
import { consentPagePath, dashboardUrl, isMcpResourceUrl } from "./urls";

/** Who an MCP OAuth access token acts as. */
export type McpOAuthPrincipal = {
    grantId: string;
    clientId: string;
    clientName: string | null;
    userId: string;
    readOnly: boolean;
    serverAdmin: boolean;
    /**
     * What orgs' security policies are checked against (orgPolicy.ts): the
     * dashboard session the dashboard assistant runs in, or for a grant,
     * when the user signed in to approve it.
     */
    signIn: { sessionId: string } | { signedInAt: number | null };
};

export function scopeForGrant(readOnly: boolean, serverAdmin = false): string {
    const base = readOnly ? SCOPE_READ : SCOPE_FULL;
    return serverAdmin ? `${base} ${SCOPE_SERVER_ADMIN}` : base;
}

/**
 * Registered MCP clients. Anyone may register (open dynamic client
 * registration): a client gets nothing until an admin approves it on the
 * consent page. Every client is public (PKCE, no secret), so no client
 * secrets are stored.
 */
export const clientsStore: OAuthRegisteredClientsStore = {
    async getClient(clientId) {
        const [row] = await db
            .select()
            .from(mcpOAuthClients)
            .where(eq(mcpOAuthClients.clientId, clientId))
            .limit(1);
        if (!row) return undefined;
        return JSON.parse(row.metadata) as OAuthClientInformationFull;
    },

    async registerClient(client) {
        const info = {
            ...client,
            // public client: the SDK generated a secret for confidential
            // registrations; drop it so none is stored or required
            client_secret: undefined,
            client_secret_expires_at: undefined,
            token_endpoint_auth_method: "none"
        } as OAuthClientInformationFull;
        await db.insert(mcpOAuthClients).values({
            clientId: info.client_id,
            clientName: info.client_name?.slice(0, 200) ?? null,
            metadata: JSON.stringify(info),
            createdAt: nowSeconds()
        });
        return info;
    }
};

function parseScopes(requested: string[] | undefined): string[] {
    const scopes = (requested ?? []).filter((s) => s !== "");
    const unknown = scopes.filter((s) => !SUPPORTED_SCOPES.includes(s));
    if (unknown.length) {
        throw new InvalidScopeError(`Unsupported scope: ${unknown.join(" ")}`);
    }
    return scopes;
}

async function issueTokens(
    grantId: string,
    readOnly: boolean,
    serverAdmin: boolean
): Promise<OAuthTokens> {
    const accessToken = newAccessToken();
    const refreshToken = newRefreshToken();
    const now = nowSeconds();
    await db.insert(mcpOAuthTokens).values([
        {
            tokenHash: hashToken(accessToken),
            grantId,
            type: "access",
            expiresAt: now + ACCESS_TOKEN_TTL_SECONDS
        },
        {
            tokenHash: hashToken(refreshToken),
            grantId,
            type: "refresh",
            expiresAt: now + REFRESH_TOKEN_TTL_SECONDS
        }
    ]);
    await db
        .update(mcpOAuthGrants)
        .set({ lastUsedAt: now })
        .where(eq(mcpOAuthGrants.grantId, grantId));
    return {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: scopeForGrant(readOnly, serverAdmin)
    };
}

async function deleteGrant(grantId: string) {
    // codes and tokens cascade
    await db.delete(mcpOAuthGrants).where(eq(mcpOAuthGrants.grantId, grantId));
}

/**
 * How often a grant's lastUsedAt (Connected agents in the user's profile)
 * moves while its agent works: every tool call checks its token, and often
 * makes several API calls, so it's written at most this often, not per call.
 */
export const LAST_USED_RESOLUTION_SECONDS = 60;

/** Records that the agent used its grant, unless another call just did. */
async function markGrantUsed(grantId: string, now: number) {
    try {
        await db
            .update(mcpOAuthGrants)
            .set({ lastUsedAt: now })
            .where(
                and(
                    eq(mcpOAuthGrants.grantId, grantId),
                    or(
                        isNull(mcpOAuthGrants.lastUsedAt),
                        lt(
                            mcpOAuthGrants.lastUsedAt,
                            now - LAST_USED_RESOLUTION_SECONDS + 1
                        )
                    )
                )
            );
    } catch (e) {
        // never refuse a call over bookkeeping
        logger.warn("Failed to record an MCP grant's last use", e);
    }
}

/** Looks up an MCP access token. Undefined when unknown or expired. */
export async function verifyMcpAccessToken(
    token: string
): Promise<McpOAuthPrincipal | undefined> {
    if (!isMcpAccessToken(token)) return undefined;
    if (isAssistantToken(token)) return verifyAssistantToken(token);
    const [row] = await db
        .select({
            expiresAt: mcpOAuthTokens.expiresAt,
            grantId: mcpOAuthGrants.grantId,
            clientId: mcpOAuthGrants.clientId,
            userId: mcpOAuthGrants.userId,
            readOnly: mcpOAuthGrants.readOnly,
            serverAdmin: mcpOAuthGrants.serverAdmin,
            signedInAt: mcpOAuthGrants.signedInAt,
            lastUsedAt: mcpOAuthGrants.lastUsedAt,
            clientName: mcpOAuthClients.clientName
        })
        .from(mcpOAuthTokens)
        .innerJoin(
            mcpOAuthGrants,
            eq(mcpOAuthTokens.grantId, mcpOAuthGrants.grantId)
        )
        .innerJoin(
            mcpOAuthClients,
            eq(mcpOAuthGrants.clientId, mcpOAuthClients.clientId)
        )
        .where(
            and(
                eq(mcpOAuthTokens.tokenHash, hashToken(token)),
                eq(mcpOAuthTokens.type, "access")
            )
        )
        .limit(1);
    const now = nowSeconds();
    if (!row || row.expiresAt <= now) return undefined;
    if (
        row.lastUsedAt === null ||
        now - row.lastUsedAt >= LAST_USED_RESOLUTION_SECONDS
    ) {
        await markGrantUsed(row.grantId, now);
    }
    return {
        grantId: row.grantId,
        clientId: row.clientId,
        clientName: row.clientName,
        userId: row.userId,
        readOnly: row.readOnly,
        serverAdmin: row.serverAdmin,
        signIn: { signedInAt: row.signedInAt }
    };
}

/**
 * Pangolin as the OAuth authorization server for its MCP endpoint, for the
 * MCP SDK's authorize, token, register and revoke handlers. Signing in and
 * consent happen in the dashboard: authorize() saves the request and sends
 * the browser to the consent page, which signs the user in with the normal
 * login flow (see consent.ts).
 */
export const mcpOAuthProvider: OAuthServerProvider = {
    get clientsStore() {
        return clientsStore;
    },

    async authorize(
        client: OAuthClientInformationFull,
        params: AuthorizationParams,
        res: Response
    ) {
        const scopes = parseScopes(params.scopes);
        if (params.resource && !isMcpResourceUrl(params.resource)) {
            throw new InvalidTargetError(
                "resource must be this server's MCP endpoint"
            );
        }
        const requestId = randomBytes(24).toString("base64url");
        await db.insert(mcpOAuthAuthorizationRequests).values({
            requestId,
            clientId: client.client_id,
            redirectUri: params.redirectUri,
            codeChallenge: params.codeChallenge,
            state: params.state ?? null,
            scope: scopes.length ? scopes.join(" ") : null,
            resource: params.resource?.href ?? null,
            expiresAt: nowSeconds() + AUTHORIZATION_REQUEST_TTL_SECONDS
        });
        res.redirect(302, `${dashboardUrl()}${consentPagePath(requestId)}`);
    },

    async challengeForAuthorizationCode(client, authorizationCode) {
        const [row] = await db
            .select({
                codeChallenge: mcpOAuthCodes.codeChallenge,
                expiresAt: mcpOAuthCodes.expiresAt,
                clientId: mcpOAuthGrants.clientId
            })
            .from(mcpOAuthCodes)
            .innerJoin(
                mcpOAuthGrants,
                eq(mcpOAuthCodes.grantId, mcpOAuthGrants.grantId)
            )
            .where(eq(mcpOAuthCodes.codeHash, hashToken(authorizationCode)))
            .limit(1);
        if (
            !row ||
            row.clientId !== client.client_id ||
            row.expiresAt <= nowSeconds()
        ) {
            throw new InvalidGrantError("Invalid authorization code");
        }
        return row.codeChallenge;
    },

    async exchangeAuthorizationCode(
        client,
        authorizationCode,
        _codeVerifier,
        redirectUri,
        resource
    ) {
        const codeHash = hashToken(authorizationCode);
        // one use only: the code is deleted whether or not the exchange works
        const [code] = await db
            .delete(mcpOAuthCodes)
            .where(eq(mcpOAuthCodes.codeHash, codeHash))
            .returning();
        if (!code || code.expiresAt <= nowSeconds()) {
            throw new InvalidGrantError("Invalid authorization code");
        }
        const [grant] = await db
            .select()
            .from(mcpOAuthGrants)
            .where(eq(mcpOAuthGrants.grantId, code.grantId))
            .limit(1);
        if (!grant || grant.clientId !== client.client_id) {
            throw new InvalidGrantError("Invalid authorization code");
        }
        if (redirectUri !== undefined && redirectUri !== code.redirectUri) {
            throw new InvalidGrantError("redirect_uri does not match");
        }
        if (resource && grant.resource && resource.href !== grant.resource) {
            throw new InvalidTargetError("resource does not match");
        }
        return issueTokens(grant.grantId, grant.readOnly, grant.serverAdmin);
    },

    async exchangeRefreshToken(client, refreshToken, scopes, resource) {
        const [row] = await db
            .select({
                tokenHash: mcpOAuthTokens.tokenHash,
                expiresAt: mcpOAuthTokens.expiresAt,
                usedAt: mcpOAuthTokens.usedAt,
                grantId: mcpOAuthGrants.grantId,
                clientId: mcpOAuthGrants.clientId,
                readOnly: mcpOAuthGrants.readOnly,
                serverAdmin: mcpOAuthGrants.serverAdmin,
                resource: mcpOAuthGrants.resource
            })
            .from(mcpOAuthTokens)
            .innerJoin(
                mcpOAuthGrants,
                eq(mcpOAuthTokens.grantId, mcpOAuthGrants.grantId)
            )
            .where(
                and(
                    eq(mcpOAuthTokens.tokenHash, hashToken(refreshToken)),
                    eq(mcpOAuthTokens.type, "refresh")
                )
            )
            .limit(1);
        if (!row || row.clientId !== client.client_id) {
            throw new InvalidGrantError("Invalid refresh token");
        }
        if (row.usedAt !== null) {
            // a refresh token that was already exchanged is being replayed:
            // assume it leaked and revoke everything issued from this grant
            await deleteGrant(row.grantId);
            throw new InvalidGrantError("Refresh token already used");
        }
        if (row.expiresAt <= nowSeconds()) {
            throw new InvalidGrantError("Refresh token expired");
        }
        const requested = parseScopes(scopes);
        if (row.readOnly && requested.includes(SCOPE_FULL)) {
            throw new InvalidScopeError(
                "This authorization is read-only; sign in again for full access"
            );
        }
        if (!row.serverAdmin && requested.includes(SCOPE_SERVER_ADMIN)) {
            throw new InvalidScopeError(
                "This authorization doesn't include server admin access; sign in again to allow it"
            );
        }
        if (resource && row.resource && resource.href !== row.resource) {
            throw new InvalidTargetError("resource does not match");
        }
        // mark used only if nobody else exchanged it in the meantime
        const marked = await db
            .update(mcpOAuthTokens)
            .set({ usedAt: nowSeconds() })
            .where(
                and(
                    eq(mcpOAuthTokens.tokenHash, row.tokenHash),
                    eq(mcpOAuthTokens.type, "refresh"),
                    isNull(mcpOAuthTokens.usedAt)
                )
            )
            .returning({ usedAt: mcpOAuthTokens.usedAt });
        if (marked.length === 0) {
            throw new InvalidGrantError("Invalid refresh token");
        }
        return issueTokens(row.grantId, row.readOnly, row.serverAdmin);
    },

    async verifyAccessToken(token): Promise<AuthInfo> {
        const principal = await verifyMcpAccessToken(token);
        if (!principal) {
            throw new InvalidTokenError("Invalid or expired access token");
        }
        return {
            token,
            clientId: principal.clientId,
            scopes: scopeForGrant(
                principal.readOnly,
                principal.serverAdmin
            ).split(" "),
            extra: { ...principal }
        };
    },

    async revokeToken(client, request: OAuthTokenRevocationRequest) {
        const [row] = await db
            .select({
                tokenHash: mcpOAuthTokens.tokenHash,
                type: mcpOAuthTokens.type,
                grantId: mcpOAuthGrants.grantId,
                clientId: mcpOAuthGrants.clientId
            })
            .from(mcpOAuthTokens)
            .innerJoin(
                mcpOAuthGrants,
                eq(mcpOAuthTokens.grantId, mcpOAuthGrants.grantId)
            )
            .where(eq(mcpOAuthTokens.tokenHash, hashToken(request.token)))
            .limit(1);
        // RFC 7009: unknown tokens, or another client's, are ignored
        if (!row || row.clientId !== client.client_id) return;
        if (row.type === "refresh") {
            // revoking the refresh token ends the whole authorization
            await deleteGrant(row.grantId);
        } else {
            await db
                .delete(mcpOAuthTokens)
                .where(eq(mcpOAuthTokens.tokenHash, row.tokenHash));
        }
    }
};

/**
 * Deletes expired consent requests, codes and tokens, and grants that can't
 * be used any more.
 */
export async function cleanUpExpiredMcpOAuth(): Promise<void> {
    const now = nowSeconds();
    await db
        .delete(mcpOAuthAuthorizationRequests)
        .where(lt(mcpOAuthAuthorizationRequests.expiresAt, now));
    await db.delete(mcpOAuthCodes).where(lt(mcpOAuthCodes.expiresAt, now));
    await db.delete(mcpOAuthTokens).where(lt(mcpOAuthTokens.expiresAt, now));

    // a grant lives while it has an unused refresh token or a pending code
    await db.delete(mcpOAuthGrants).where(
        and(
            notExists(
                db
                    .select({ one: sql`1` })
                    .from(mcpOAuthTokens)
                    .where(
                        and(
                            eq(mcpOAuthTokens.grantId, mcpOAuthGrants.grantId),
                            eq(mcpOAuthTokens.type, "refresh"),
                            isNull(mcpOAuthTokens.usedAt)
                        )
                    )
            ),
            notExists(
                db
                    .select({ one: sql`1` })
                    .from(mcpOAuthCodes)
                    .where(eq(mcpOAuthCodes.grantId, mcpOAuthGrants.grantId))
            )
        )
    );
}

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Hourly cleanup of expired MCP OAuth rows. */
export function initMcpOAuthCleanupInterval() {
    const run = async () => {
        try {
            sweepAssistantTokens();
            await cleanUpExpiredMcpOAuth();
        } catch (e) {
            logger.error("Failed to clean up expired MCP OAuth data", {
                error: e instanceof Error ? e.message : e
            });
        }
    };
    run();
    return setInterval(run, CLEANUP_INTERVAL_MS);
}

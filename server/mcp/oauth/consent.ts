import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import {
    db,
    mcpOAuthAuthorizationRequests,
    mcpOAuthClients,
    mcpOAuthCodes,
    mcpOAuthGrants,
    orgs,
    users
} from "@server/db";
import { listUserAdminOrgIds } from "./adminOrgs";
import {
    AUTHORIZATION_CODE_TTL_SECONDS,
    SCOPE_FULL,
    SCOPE_READ,
    hashToken,
    newAuthorizationCode,
    nowSeconds
} from "./tokens";

/**
 * The consent step of MCP OAuth: a signed-in Pangolin user approves or denies
 * a client's pending authorization request. Only admins can approve: org
 * admins, whose token acts as them in every org where they are admin, and
 * server admins, who can also allow server admin access (the root-only
 * routes). A server admin who isn't admin of any org must allow it.
 */

export type McpAuthorizationRequestDetails = {
    clientName: string | null;
    clientUri: string | null;
    /** where the user is sent back to, shown so they can spot an impostor */
    redirectHost: string;
    /** the client asked only for read access, so full access can't be picked */
    readOnlyRequested: boolean;
    /** orgs the client will be able to manage */
    adminOrgs: { orgId: string; name: string }[];
    /**
     * the user is a server admin, so they can allow server admin access. With
     * no adminOrgs, they can approve only by allowing it.
     */
    serverAdmin: boolean;
};

export class McpAuthorizationRequestError extends Error {}

async function loadRequest(requestId: string) {
    const [row] = await db
        .select({
            request: mcpOAuthAuthorizationRequests,
            client: mcpOAuthClients
        })
        .from(mcpOAuthAuthorizationRequests)
        .innerJoin(
            mcpOAuthClients,
            eq(mcpOAuthAuthorizationRequests.clientId, mcpOAuthClients.clientId)
        )
        .where(eq(mcpOAuthAuthorizationRequests.requestId, requestId))
        .limit(1);
    if (!row || row.request.expiresAt <= nowSeconds()) {
        throw new McpAuthorizationRequestError(
            "This authorization request is invalid or has expired. Start the connection again from your MCP client."
        );
    }
    return row;
}

function isReadOnlyRequest(scope: string | null): boolean {
    const scopes = (scope ?? "").split(" ").filter(Boolean);
    return scopes.includes(SCOPE_READ) && !scopes.includes(SCOPE_FULL);
}

async function isServerAdmin(userId: string): Promise<boolean> {
    const [row] = await db
        .select({ serverAdmin: users.serverAdmin })
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1);
    return !!row?.serverAdmin;
}

async function adminOrgsWithNames(userId: string) {
    const orgIds = await listUserAdminOrgIds(userId);
    if (orgIds.length === 0) return [];
    const rows = await db
        .select({ orgId: orgs.orgId, name: orgs.name })
        .from(orgs)
        .where(inArray(orgs.orgId, orgIds));
    return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getMcpAuthorizationRequest(
    requestId: string,
    userId: string
): Promise<McpAuthorizationRequestDetails> {
    const { request, client } = await loadRequest(requestId);
    const metadata = JSON.parse(client.metadata) as { client_uri?: string };
    return {
        clientName: client.clientName,
        clientUri: metadata.client_uri ?? null,
        redirectHost: new URL(request.redirectUri).host || request.redirectUri,
        readOnlyRequested: isReadOnlyRequest(request.scope),
        adminOrgs: await adminOrgsWithNames(userId),
        serverAdmin: await isServerAdmin(userId)
    };
}

function redirectWith(
    redirectUri: string,
    params: Record<string, string | null>
): string {
    const url = new URL(redirectUri);
    for (const [name, value] of Object.entries(params)) {
        if (value !== null) url.searchParams.set(name, value);
    }
    return url.href;
}

/**
 * Approves the request for the user: creates the grant and a one-time code,
 * and returns the client's redirect URL carrying the code.
 */
export async function approveMcpAuthorizationRequest(
    requestId: string,
    userId: string,
    options: {
        readOnly: boolean;
        serverAdmin?: boolean;
        /** the approving session's issuedAt (orgs' max session length) */
        signedInAt?: number | null;
    }
): Promise<{ redirectUrl: string }> {
    const { request } = await loadRequest(requestId);

    const [adminOrgIds, userIsServerAdmin] = await Promise.all([
        listUserAdminOrgIds(userId),
        isServerAdmin(userId)
    ]);
    if (options.serverAdmin && !userIsServerAdmin) {
        throw new McpAuthorizationRequestError(
            "Only server admins can allow server admin access."
        );
    }
    const serverAdmin = !!options.serverAdmin;
    if (adminOrgIds.length === 0 && !serverAdmin) {
        throw new McpAuthorizationRequestError(
            userIsServerAdmin
                ? "You aren't an admin of any organization: allow server admin access to connect."
                : "Only organization admins can connect MCP clients."
        );
    }

    const readOnly = options.readOnly || isReadOnlyRequest(request.scope);
    const code = newAuthorizationCode();
    const grantId = randomUUID();
    const now = nowSeconds();

    const consumed = await db.transaction(async (trx) => {
        // the request is used once, by whoever decides first
        const deleted = await trx
            .delete(mcpOAuthAuthorizationRequests)
            .where(eq(mcpOAuthAuthorizationRequests.requestId, requestId))
            .returning({ requestId: mcpOAuthAuthorizationRequests.requestId });
        if (deleted.length === 0) return false;
        await trx.insert(mcpOAuthGrants).values({
            grantId,
            clientId: request.clientId,
            userId,
            readOnly,
            serverAdmin,
            resource: request.resource,
            createdAt: now,
            signedInAt: options.signedInAt ?? null
        });
        await trx.insert(mcpOAuthCodes).values({
            codeHash: hashToken(code),
            grantId,
            redirectUri: request.redirectUri,
            codeChallenge: request.codeChallenge,
            expiresAt: now + AUTHORIZATION_CODE_TTL_SECONDS
        });
        return true;
    });
    if (!consumed) {
        throw new McpAuthorizationRequestError(
            "This authorization request was already used."
        );
    }

    return {
        redirectUrl: redirectWith(request.redirectUri, {
            code,
            state: request.state
        })
    };
}

/** Denies the request and returns the client's redirect URL carrying the error. */
export async function denyMcpAuthorizationRequest(
    requestId: string
): Promise<{ redirectUrl: string }> {
    const { request } = await loadRequest(requestId);
    await db
        .delete(mcpOAuthAuthorizationRequests)
        .where(eq(mcpOAuthAuthorizationRequests.requestId, requestId));
    return {
        redirectUrl: redirectWith(request.redirectUri, {
            error: "access_denied",
            error_description: "The user denied the request",
            state: request.state
        })
    };
}

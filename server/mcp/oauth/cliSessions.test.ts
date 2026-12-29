import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { authenticated } from "#dynamic/routers/integration";
import { db, roles, userOrgRoles, userOrgs, users } from "@server/db";
import { errorHandlerMiddleware } from "@server/middlewares";
import {
    createSession,
    generateSessionToken,
    invalidateSession,
    SESSION_COOKIE_NAME
} from "@server/auth/sessions/app";
import {
    createTestAdminRole,
    createTestOrg,
    deleteTestOrg,
    testId
} from "@test/db";
import { CLI_READ_ONLY_HEADER, CLI_SESSION_TOKEN_PREFIX } from "./cliSessions";

/**
 * The integration API called by the Pangolin CLI with its login session:
 * the user, in the orgs where they're admin, until the session ends.
 */

let server: Server;
let baseUrl: string;
let orgId: string;
let otherOrgId: string;
const userId = testId("cli-session-user");

async function newSessionToken(): Promise<string> {
    const token = generateSessionToken();
    await createSession(token, userId);
    return token;
}

function call(
    path: string,
    headers: Record<string, string>,
    init: RequestInit = {}
) {
    return fetch(`${baseUrl}/v1${path}`, { ...init, headers });
}

const bearer = (token: string) => ({
    authorization: `Bearer ${CLI_SESSION_TOKEN_PREFIX}${token}`
});

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    // admin of orgId, plain member of otherOrgId
    await db.insert(userOrgs).values([
        { userId, orgId },
        { userId, orgId: otherOrgId }
    ]);
    const adminRoleId = await createTestAdminRole(orgId);
    const [member] = await db
        .insert(roles)
        .values({ orgId: otherOrgId, name: "Member", isAdmin: false })
        .returning({ roleId: roles.roleId });
    await db.insert(userOrgRoles).values([
        { userId, orgId, roleId: adminRoleId },
        { userId, orgId: otherOrgId, roleId: member.roleId }
    ]);

    const app = express();
    app.use(express.json());
    app.use("/v1", authenticated);
    app.use(errorHandlerMiddleware);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    await new Promise((resolve) => server?.close(resolve));
    // sessions cascade
    await db.delete(users).where(eq(users.userId, userId));
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
});

describe("integration API with a CLI session", { timeout: 60_000 }, () => {
    test("acts as the user in the orgs they administer", async () => {
        const token = await newSessionToken();
        const res = await call(`/org/${orgId}/sites`, bearer(token));
        assert.equal(res.status, 200);

        const other = await call(`/org/${otherOrgId}/sites`, bearer(token));
        assert.equal(other.status, 403);
    });

    test("needs the header: the session cookie isn't accepted", async () => {
        const token = await newSessionToken();
        const res = await call(`/org/${orgId}/sites`, {
            cookie: `${SESSION_COOKIE_NAME}=${token}`
        });
        assert.equal(res.status, 401);
    });

    test("refuses unknown and signed-out sessions", async () => {
        const unknown = await call(
            `/org/${orgId}/sites`,
            bearer(generateSessionToken())
        );
        assert.equal(unknown.status, 401);
        assert.match((await unknown.json()).message, /pangolin login/);

        const empty = await call(`/org/${orgId}/sites`, {
            authorization: `Bearer ${CLI_SESSION_TOKEN_PREFIX}`
        });
        assert.equal(empty.status, 401);

        const token = generateSessionToken();
        const session = await createSession(token, userId);
        assert.equal(
            (await call(`/org/${orgId}/sites`, bearer(token))).status,
            200
        );
        await invalidateSession(session.sessionId);
        assert.equal(
            (await call(`/org/${orgId}/sites`, bearer(token))).status,
            401
        );
    });

    test("read-only allows GET and refuses changes", async () => {
        const token = await newSessionToken();
        const headers = { ...bearer(token), [CLI_READ_ONLY_HEADER]: "true" };
        assert.equal((await call(`/org/${orgId}/sites`, headers)).status, 200);
        const res = await call(
            `/org/${orgId}`,
            {
                ...headers,
                "content-type": "application/json"
            },
            { method: "POST", body: JSON.stringify({ name: "Renamed" }) }
        );
        assert.equal(res.status, 403);
        assert.match((await res.json()).message, /read-only/);
    });
});

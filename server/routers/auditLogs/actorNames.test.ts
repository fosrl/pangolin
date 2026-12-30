import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, logsDb, requestAuditLog, users } from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { queryRequestAuditLogs } from "./queryRequestAuditLog";
import {
    getActorFilterAttributes,
    withActorDisplayNames,
    withUserDisplayNames
} from "./actorNames";

const withEmail = testId("user");
const withName = testId("user");
const usernameOnly = testId("user");
const deleted = testId("user");
// Two people can share a username when they come from different IdPs
const sharedUsername = testId("shared");
let orgId: string;

before(async () => {
    orgId = await createTestOrg();
    await db.insert(users).values(
        [
            {
                userId: withEmail,
                username: sharedUsername,
                name: "Has Email",
                email: `${withEmail}@example.com`
            },
            { userId: withName, username: sharedUsername, name: "Has Name" },
            { userId: usernameOnly, username: "just-username" }
        ].map((user) => ({
            ...user,
            type: "oidc",
            dateCreated: new Date().toISOString()
        }))
    );
    await logsDb.insert(requestAuditLog).values(
        [withEmail, withName].map((actorId) => ({
            timestamp: Math.floor(Date.now() / 1000) - 60,
            orgId,
            action: true,
            reason: 100,
            actorType: "user",
            actor: sharedUsername,
            actorId
        }))
    );
});

after(async () => {
    await db
        .delete(users)
        .where(inArray(users.userId, [withEmail, withName, usernameOnly]));
    if (orgId) {
        await logsDb
            .delete(requestAuditLog)
            .where(eq(requestAuditLog.orgId, orgId));
        await deleteTestOrg(orgId);
    }
});

test("actors show email, then name, then username", async () => {
    const logs = await withActorDisplayNames(
        [withEmail, withName, usernameOnly].map((actorId) => ({
            actor: "saved",
            actorType: "user",
            actorId
        }))
    );

    assert.deepEqual(
        logs.map((log) => log.actorDisplayName),
        [`${withEmail}@example.com`, "Has Name", "just-username"]
    );
    assert.ok(logs.every((log) => log.actor === "saved"));
});

test("API keys, deleted users and missing actors keep the saved name", async () => {
    const logs = await withActorDisplayNames([
        // Not a user, even though the ID matches one
        { actor: "My key", actorType: "apiKey", actorId: withEmail },
        { actor: "gone", actorType: "user", actorId: deleted },
        { actor: null, actorType: null, actorId: null }
    ]);

    assert.deepEqual(
        logs.map((log) => log.actorDisplayName),
        ["My key", "gone", null]
    );
});

test("user logs get a display name, or null for unknown users", async () => {
    const logs = await withUserDisplayNames([
        { userId: withName },
        { userId: deleted },
        { userId: null }
    ]);

    assert.deepEqual(
        logs.map((log) => log.userDisplayName),
        ["Has Name", null, null]
    );
});

test("a renamed user is one filter option", async () => {
    const filters = await getActorFilterAttributes([
        { actor: "old", actorType: "user", actorId: withName },
        { actor: "new", actorType: "user", actorId: withName }
    ]);

    assert.deepEqual(filters.actors, ["old", "new"]);
    assert.deepEqual(filters.actorOptions, [
        { id: withName, type: "user", name: "Has Name" }
    ]);
});

test("the request log tells apart users with the same username", async () => {
    let body: any;
    const res = {
        status() {
            return this;
        },
        send(payload: unknown) {
            body = payload;
            return this;
        }
    };

    await queryRequestAuditLogs(
        { query: { actorId: withName }, params: { orgId } } as any,
        res as any,
        (err?: unknown) => assert.fail(String(err))
    );

    assert.equal(body.data.log.length, 1);
    assert.equal(body.data.log[0].actorId, withName);
    assert.equal(body.data.log[0].actorDisplayName, "Has Name");
    assert.equal(body.data.filterAttributes.actorOptions.length, 2);
});

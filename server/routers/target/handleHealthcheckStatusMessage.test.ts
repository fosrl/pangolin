import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    sites,
    statusHistory,
    logsDb,
    targetHealthCheck
} from "@server/db";
import { and, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";
// Loaded the way the server loads it, websocket server first: importing the
// handler module on its own runs into an import cycle.
import "#dynamic/routers/ws";
import { messageHandlers } from "@server/routers/ws/messageHandlers";

const handler = messageHandlers["newt/healthcheck/status"];

let orgId: string;
let siteId: number;
let otherSiteId: number;

before(async () => {
    orgId = await createTestOrg();
    const rows = await db
        .insert(sites)
        .values([
            { orgId, niceId: "a", name: "a", type: "newt" },
            { orgId, niceId: "b", name: "b", type: "newt" }
        ])
        .returning({ siteId: sites.siteId });
    [siteId, otherSiteId] = rows.map((row) => row.siteId);
});

after(async () => {
    if (orgId) {
        await logsDb
            .delete(statusHistory)
            .where(eq(statusHistory.orgId, orgId));
        await deleteTestOrg(orgId);
    }
});

async function createCheck(onSiteId: number) {
    const [check] = await db
        .insert(targetHealthCheck)
        .values({
            orgId,
            siteId: onSiteId,
            hcEnabled: true,
            hcHealth: "unhealthy"
        })
        .returning({ id: targetHealthCheck.targetHealthCheckId });
    return check.id;
}

async function healthOf(id: number) {
    const [row] = await db
        .select({ health: targetHealthCheck.hcHealth })
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetHealthCheckId, id));
    return row.health;
}

function report(...ids: number[]) {
    return handler({
        message: {
            type: "newt/healthcheck/status",
            data: {
                targets: Object.fromEntries(
                    ids.map((id) => [id, { status: "healthy" }])
                )
            }
        },
        client: { newtId: "test", siteId }
    } as any);
}

// What drizzle throws when Postgres can't be reached: the reason is only in
// the cause.
function queryError(cause: object) {
    return Object.assign(new Error("Failed query: select ..."), { cause });
}

test("a status write that fails while the database restarts is retried", async (t) => {
    const id = await createCheck(siteId);
    const transaction = t.mock.method(db, "transaction");
    transaction.mock.mockImplementationOnce((() =>
        Promise.reject(queryError({ code: "57P03" }))) as any);

    await report(id);

    assert.equal(transaction.mock.callCount(), 2);
    assert.equal(await healthOf(id), "healthy");
});

test("a status read that can't get a connection is retried", async (t) => {
    const id = await createCheck(siteId);
    const select = t.mock.method(db, "select");
    select.mock.mockImplementationOnce(() => {
        throw queryError(new Error("timeout exceeded when trying to connect"));
    });

    await report(id);

    assert.equal(await healthOf(id), "healthy");
});

test("a health check on another site is not updated", async () => {
    const own = await createCheck(siteId);
    const other = await createCheck(otherSiteId);

    await report(own, other);

    assert.equal(await healthOf(own), "healthy");
    assert.equal(await healthOf(other), "unhealthy");
});

test("the same change reported by several messages at once is recorded once", async () => {
    const id = await createCheck(siteId);

    await Promise.all([report(id), report(id), report(id)]);

    assert.equal(await healthOf(id), "healthy");
    const rows = await logsDb
        .select({ status: statusHistory.status })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, "health_check"),
                eq(statusHistory.entityId, id)
            )
        );
    assert.deepEqual(rows, [{ status: "healthy" }]);
});

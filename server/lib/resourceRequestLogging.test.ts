import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, resources } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import {
    getResourcesWithRequestLoggingDisabled,
    invalidateResourceRequestLoggingCache,
    isResourceRequestLoggingEnabled
} from "./resourceRequestLogging";

let orgId: string;
let loggedId: number;
let unloggedId: number;

before(async () => {
    orgId = await createTestOrg();

    const [logged] = await db
        .insert(resources)
        .values({ orgId, niceId: testId("res"), name: "logged" })
        .returning();
    loggedId = logged.resourceId;

    const [unlogged] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("res"),
            name: "unlogged",
            requestLogging: false
        })
        .returning();
    unloggedId = unlogged.resourceId;
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("request logging defaults to on for new resources", async () => {
    assert.equal(await isResourceRequestLoggingEnabled(loggedId), true);
});

test("request logging is off when the resource disables it", async () => {
    assert.equal(await isResourceRequestLoggingEnabled(unloggedId), false);
});

test("an unknown resource keeps logging on", async () => {
    assert.equal(await isResourceRequestLoggingEnabled(2_000_000_000), true);
});

test("a change shows up after the cache is invalidated", async () => {
    assert.equal(await isResourceRequestLoggingEnabled(loggedId), true);

    await db
        .update(resources)
        .set({ requestLogging: false })
        .where(eq(resources.resourceId, loggedId));
    await invalidateResourceRequestLoggingCache(loggedId);
    assert.equal(await isResourceRequestLoggingEnabled(loggedId), false);

    await db
        .update(resources)
        .set({ requestLogging: true })
        .where(eq(resources.resourceId, loggedId));
    await invalidateResourceRequestLoggingCache(loggedId);
    assert.equal(await isResourceRequestLoggingEnabled(loggedId), true);
});

test("batch lookup returns only the resources with logging off", async () => {
    const disabled = await getResourcesWithRequestLoggingDisabled([
        loggedId,
        unloggedId,
        unloggedId
    ]);
    assert.deepEqual([...disabled], [unloggedId]);
});

test("batch lookup of no ids is empty", async () => {
    const disabled = await getResourcesWithRequestLoggingDisabled([]);
    assert.equal(disabled.size, 0);
});

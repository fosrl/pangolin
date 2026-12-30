import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
    db,
    logsDb,
    resources,
    sites,
    statusHistory,
    targetHealthCheck,
    targets
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { updateTarget } from "./updateTarget";

const headers = [{ name: "X-Check", value: "1" }];

let orgId: string;
let siteId: number;
let resourceId: number;

before(async () => {
    orgId = await createTestOrg();
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: testId("site"),
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
    siteId = site.siteId;
    const [resource] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name: testId("resource"),
            mode: "http"
        })
        .returning({ resourceId: resources.resourceId });
    resourceId = resource.resourceId;
});

after(async () => {
    if (orgId) {
        await logsDb
            .delete(statusHistory)
            .where(eq(statusHistory.orgId, orgId));
        await deleteTestOrg(orgId);
    }
});

async function createTarget(hcHealth: "healthy" | "unhealthy") {
    const [target] = await db
        .insert(targets)
        .values({ resourceId, siteId, ip: "10.0.0.5", port: 8080 })
        .returning({ targetId: targets.targetId });
    await db.insert(targetHealthCheck).values({
        orgId,
        siteId,
        targetId: target.targetId,
        name: testId("hc"),
        hcEnabled: true,
        hcPath: "/health",
        hcHostname: "10.0.0.5",
        hcPort: 8080,
        hcHeaders: JSON.stringify(headers),
        hcHealth
    });
    return target.targetId;
}

async function update(targetId: number, body: Record<string, unknown>) {
    let status = 0;
    const res = {
        status: (code: number) => {
            status = code;
            return res;
        },
        send: () => res
    } as unknown as Response;
    let nextArg: unknown;
    await updateTarget(
        {
            params: { targetId: String(targetId) },
            body: { siteId, ip: "10.0.0.5", ...body }
        } as unknown as Request,
        res,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );
    assert.equal(nextArg, undefined);
    assert.equal(status, 200);

    const [healthCheck] = await db
        .select({
            hcEnabled: targetHealthCheck.hcEnabled,
            hcHeaders: targetHealthCheck.hcHeaders,
            hcHealth: targetHealthCheck.hcHealth
        })
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetId, targetId));
    return healthCheck;
}

test("an update without health check fields keeps the health check", async () => {
    const targetId = await createTarget("unhealthy");

    assert.deepEqual(await update(targetId, { port: 9090 }), {
        hcEnabled: true,
        hcHeaders: JSON.stringify(headers),
        hcHealth: "unhealthy"
    });

    const [target] = await db
        .select({ port: targets.port })
        .from(targets)
        .where(eq(targets.targetId, targetId));
    assert.equal(target.port, 9090);
});

for (const hcEnabled of [false, null]) {
    test(`hcEnabled ${hcEnabled} turns the health check off`, async () => {
        const targetId = await createTarget("unhealthy");
        const healthCheck = await update(targetId, { hcEnabled });
        assert.equal(healthCheck.hcEnabled, false);
        assert.equal(healthCheck.hcHealth, "unknown");
    });
}

test("hcHeaders null clears the headers", async () => {
    const targetId = await createTarget("healthy");
    const healthCheck = await update(targetId, { hcHeaders: null });
    assert.equal(healthCheck.hcHeaders, null);
    assert.equal(healthCheck.hcEnabled, true);
});

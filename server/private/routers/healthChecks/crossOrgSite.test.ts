/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

// A standalone health check runs on the Newt of the site it names. Create and
// update must reject a siteId from another org, and a row that already points
// at another org's site must not be sent to that site's Newt or expose its
// name (GHSA-3w78).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db, sites, targetHealthCheck } from "@server/db";
import { createHealthCheck } from "./createHealthCheck";
import { updateHealthCheck } from "./updateHealthCheck";
import { listHealthChecks } from "./listHealthChecks";
import { buildTargetConfigurationForNewtClient } from "@server/routers/newt/buildConfiguration";
import { createTestOrg, deleteTestOrg } from "@test/db";

let attackerOrg: string;
let victimOrg: string;
let attackerSiteId: number;
let victimSiteId: number;

const check = {
    name: "probe",
    hcEnabled: true,
    hcMode: "tcp",
    hcHostname: "10.0.0.5",
    hcPort: 22
};

before(async () => {
    attackerOrg = await createTestOrg();
    victimOrg = await createTestOrg();
    [{ siteId: attackerSiteId }] = await db
        .insert(sites)
        .values({
            orgId: attackerOrg,
            niceId: "attacker-site",
            name: "attacker-site",
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
    [{ siteId: victimSiteId }] = await db
        .insert(sites)
        .values({
            orgId: victimOrg,
            niceId: "victim-site",
            name: "victim-site",
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
});

after(async () => {
    if (attackerOrg) await deleteTestOrg(attackerOrg);
    if (victimOrg) await deleteTestOrg(victimOrg);
});

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;

async function call(
    handler: Handler,
    params: Record<string, string>,
    body: unknown = {},
    query: Record<string, string> = {}
) {
    let status: number | undefined;
    let payload: any;
    const res = {
        status(code: number) {
            status = code;
            return this;
        },
        send(data: unknown) {
            payload = data;
            return this;
        }
    } as unknown as Response;

    let nextErr: any;
    await handler({ params, body, query } as unknown as Request, res, ((
        err?: unknown
    ) => {
        nextErr = err;
    }) as NextFunction);
    return { status, payload, nextErr };
}

async function checksOnSite(siteId: number) {
    return db
        .select()
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.siteId, siteId));
}

test("creating a health check on another org's site is rejected", async () => {
    const r = await call(
        createHealthCheck,
        { orgId: attackerOrg },
        { ...check, siteId: victimSiteId }
    );
    assert.equal(r.nextErr?.status, 404);
    assert.equal((await checksOnSite(victimSiteId)).length, 0);
});

test("moving a health check onto another org's site is rejected", async () => {
    const c = await call(
        createHealthCheck,
        { orgId: attackerOrg },
        { ...check, siteId: attackerSiteId }
    );
    assert.equal(c.status, 201);
    const id = c.payload.data.targetHealthCheckId;

    const u = await call(
        updateHealthCheck,
        { orgId: attackerOrg, healthCheckId: String(id) },
        { siteId: victimSiteId }
    );
    assert.equal(u.nextErr?.status, 404);

    const [row] = await db
        .select()
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetHealthCheckId, id));
    assert.equal(row.siteId, attackerSiteId);
});

test("an existing cross-org row is not sent to the site's Newt or listed with its name", async () => {
    // Rows written before the fix still point at the other org's site.
    const [injected] = await db
        .insert(targetHealthCheck)
        .values({ ...check, orgId: attackerOrg, siteId: victimSiteId })
        .returning();
    const [own] = await db
        .insert(targetHealthCheck)
        .values({ ...check, orgId: victimOrg, siteId: victimSiteId })
        .returning();

    const { validHealthCheckTargets } =
        await buildTargetConfigurationForNewtClient(victimSiteId);
    const ids = validHealthCheckTargets.map((t) => t.id);
    assert.ok(ids.includes(own.targetHealthCheckId));
    assert.ok(!ids.includes(injected.targetHealthCheckId));

    const list = await call(listHealthChecks, { orgId: attackerOrg });
    const listed = list.payload.data.healthChecks.find(
        (h: any) => h.targetHealthCheckId === injected.targetHealthCheckId
    );
    assert.equal(listed?.siteName, null);
    assert.equal(listed?.siteNiceId, null);
});

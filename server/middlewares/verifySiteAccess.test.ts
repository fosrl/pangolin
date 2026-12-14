// verifySiteAccess must reject a site from another org than the one an earlier
// middleware already authorized. Route stacks that rely on this:
//
//   PUT /resource/:resourceId/target
//     verifyResourceAccess -> verifySiteAccess -> ...
//   POST /target/:targetId
//     verifyTargetAccess -> verifySiteAccess -> ...
//
// The first middleware sets req.userOrgId to the resource's org. Without the
// check, a caller with access to a resource in their own org could bind a
// target to a site in someone else's org.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { db, sites } from "@server/db";
import { verifySiteAccess } from "./verifySiteAccess";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let attackerOrg: string;
let victimOrg: string;
let victimSiteId: number;

before(async () => {
    attackerOrg = await createTestOrg();
    victimOrg = await createTestOrg();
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

async function run(userOrgId: string | undefined) {
    const req = {
        user: { userId: testId("user") },
        params: { siteId: String(victimSiteId) },
        body: {},
        query: {},
        userOrgId
    } as unknown as Request;
    let nextArg: any = "next not called";
    await verifySiteAccess(
        req,
        {} as Response,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );
    return nextArg;
}

test("rejects a site outside the org already on the request", async () => {
    const err = await run(attackerOrg);
    assert.equal(err?.status, 403);
    assert.equal(err?.message, "User does not have access to this site");
});

// Same site, but the request is already scoped to the site's own org: the
// cross-org check passes and the request fails later, on org membership.
test("lets a same-org site through to the membership check", async () => {
    const err = await run(victimOrg);
    assert.equal(err?.status, 403);
    assert.equal(
        err?.message,
        "User does not have access to this organization"
    );
});

test("skips the cross-org check when no org is on the request yet", async () => {
    const err = await run(undefined);
    assert.equal(
        err?.message,
        "User does not have access to this organization"
    );
});

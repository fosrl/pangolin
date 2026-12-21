import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, siteResources } from "@server/db";
import { findConflictingSiteResourceDomain } from "@server/lib/siteResourceDomainConflict";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let orgId: string;
let httpDomain: string;
let inferenceDomain: string;
let httpSiteResourceId: number;
let inferenceSiteResourceId: number;

before(async () => {
    orgId = await createTestOrg();
    httpDomain = `${testId("http")}.example.com`;
    inferenceDomain = `${testId("inf")}.example.com`;

    const [httpRow] = await db
        .insert(siteResources)
        .values({
            orgId,
            niceId: testId("sr-http"),
            name: "HTTP Site Resource",
            mode: "http",
            fullDomain: httpDomain
        })
        .returning({ siteResourceId: siteResources.siteResourceId });
    httpSiteResourceId = httpRow.siteResourceId;

    const [infRow] = await db
        .insert(siteResources)
        .values({
            orgId,
            niceId: testId("sr-inf"),
            name: "Inference Site Resource",
            mode: "inference",
            fullDomain: inferenceDomain
        })
        .returning({ siteResourceId: siteResources.siteResourceId });
    inferenceSiteResourceId = infRow.siteResourceId;
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("rejects a second HTTP site resource with the same fullDomain", async () => {
    const conflict = await findConflictingSiteResourceDomain({
        fullDomain: httpDomain,
        isInference: false,
        orgId
    });
    assert.equal(conflict?.siteResourceId, httpSiteResourceId);
});

test("rejects a second inference site resource with the same fullDomain", async () => {
    const conflict = await findConflictingSiteResourceDomain({
        fullDomain: inferenceDomain,
        isInference: true,
        orgId
    });
    assert.equal(conflict?.siteResourceId, inferenceSiteResourceId);
});

test("allows an inference site resource to share a fullDomain with an HTTP site resource", async () => {
    const conflict = await findConflictingSiteResourceDomain({
        fullDomain: httpDomain,
        isInference: true,
        orgId
    });
    assert.equal(conflict, undefined);
});

test("allows an HTTP site resource to share a fullDomain with an inference site resource", async () => {
    const conflict = await findConflictingSiteResourceDomain({
        fullDomain: inferenceDomain,
        isInference: false,
        orgId
    });
    assert.equal(conflict, undefined);
});

test("excludes the resource being updated from conflict checks", async () => {
    const conflict = await findConflictingSiteResourceDomain({
        fullDomain: httpDomain,
        isInference: false,
        orgId,
        excludeSiteResourceId: httpSiteResourceId
    });
    assert.equal(conflict, undefined);
});

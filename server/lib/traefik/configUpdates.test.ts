import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, domains, exitNodes, resources, sites, targets } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getExitNodeScopeForResources } from "./configUpdates";

const base = `${testId("scope")}.example.com`;

let orgId: string;
let domainId: string;
let exitNodeId: number;
let connectedSiteId: number;
let neverConnectedSiteId: number;

before(async () => {
    orgId = await createTestOrg();
    domainId = testId("domain");
    await db.insert(domains).values({ domainId, baseDomain: base });

    [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "10.0.0.1",
            endpoint: "10.0.0.1:51820",
            publicKey: testId("exit-node-key"),
            listenPort: 51820
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });

    [{ siteId: connectedSiteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "connected",
            type: "newt",
            exitNodeId
        })
        .returning({ siteId: sites.siteId });
    [{ siteId: neverConnectedSiteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "never connected",
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    if (domainId)
        await db.delete(domains).where(eq(domains.domainId, domainId));
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
});

async function resource(
    name: string,
    values: Partial<typeof resources.$inferInsert> = {}
): Promise<number> {
    const [row] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name,
            fullDomain: `${name}.${base}`,
            domainId,
            ssl: true,
            ...values
        })
        .returning({ resourceId: resources.resourceId });
    return row.resourceId;
}

async function target(resourceId: number, siteId: number, enabled = true) {
    await db.insert(targets).values({
        resourceId,
        siteId,
        ip: "127.0.0.1",
        port: 80,
        enabled
    });
}

test("a resource no exit node routes reaches every node", async () => {
    const noTargets = await resource("notargets");
    assert.equal(await getExitNodeScopeForResources([noTargets]), "all");

    const waiting = await resource("waiting");
    await target(waiting, neverConnectedSiteId);
    assert.equal(await getExitNodeScopeForResources([waiting]), "all");

    const disabledTarget = await resource("disabledtarget");
    await target(disabledTarget, connectedSiteId, false);
    assert.equal(await getExitNodeScopeForResources([disabledTarget]), "all");
});

test("a routed resource reaches only the exit nodes of its sites", async () => {
    const routed = await resource("routed");
    await target(routed, connectedSiteId);
    assert.deepEqual(
        await getExitNodeScopeForResources([routed]),
        new Set([exitNodeId])
    );
});

test("an unrouted resource without a certificate to load reaches no node", async () => {
    const noSsl = await resource("nossl", { ssl: false });
    assert.deepEqual(await getExitNodeScopeForResources([noSsl]), new Set());

    const tcp = await resource("tcp", { mode: "tcp" });
    assert.deepEqual(await getExitNodeScopeForResources([tcp]), new Set());
});

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    clients,
    clientSitesAssociationsCache,
    db,
    exitNodes,
    newts,
    olms,
    sites
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { isDeviceIdTaken } from "@server/lib/deviceIds";
import { getAssociatedSiteIds } from "./batchUtils";

const olmId = testId("olm");
const dateCreated = new Date().toISOString();
let orgId: string;
let otherOrgId: string;
let exitNodeId: number;
let clientId: number;
let ownSiteId: number;
let otherSiteId: number;
let ownNewtId: string;

async function addSite(orgId: string) {
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "test",
            type: "newt",
            exitNodeId
        })
        .returning();
    const newtId = testId("newt");
    await db.insert(newts).values({
        newtId,
        secretHash: "test",
        dateCreated,
        siteId: site.siteId
    });
    return { siteId: site.siteId, newtId };
}

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    const [exitNode] = await db
        .insert(exitNodes)
        .values({
            name: testId("node"),
            address: "100.89.128.1/24",
            endpoint: "test.example.com",
            publicKey: testId("key"),
            listenPort: 51820
        })
        .returning();
    exitNodeId = exitNode.exitNodeId;
    ({ siteId: ownSiteId, newtId: ownNewtId } = await addSite(orgId));
    ({ siteId: otherSiteId } = await addSite(otherOrgId));
    const [client] = await db
        .insert(clients)
        .values({
            orgId,
            niceId: testId("client"),
            name: "test",
            subnet: "100.90.128.5/32",
            type: "olm",
            pubKey: "test"
        })
        .returning();
    clientId = client.clientId;
    await db
        .insert(olms)
        .values({ olmId, secretHash: "test", dateCreated, clientId });
    await db
        .insert(clientSitesAssociationsCache)
        .values({ clientId, siteId: ownSiteId });
});

after(async () => {
    await db
        .delete(clientSitesAssociationsCache)
        .where(eq(clientSitesAssociationsCache.clientId, clientId));
    await db.delete(olms).where(eq(olms.olmId, olmId));
    await deleteTestOrg(orgId);
    await deleteTestOrg(otherOrgId);
    await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
});

test("only sites the client can reach count as associated", async () => {
    assert.deepEqual(
        [...(await getAssociatedSiteIds(clientId, [otherSiteId, ownSiteId]))],
        [ownSiteId]
    );
    assert.equal((await getAssociatedSiteIds(clientId, [otherSiteId])).size, 0);
    assert.equal((await getAssociatedSiteIds(clientId, [])).size, 0);
});

test("newts and olms can't take each other's IDs", async () => {
    assert.equal(await isDeviceIdTaken(ownNewtId), true);
    assert.equal(await isDeviceIdTaken(olmId), true);
    assert.equal(await isDeviceIdTaken(testId("unused")), false);
});

// deleteOrgById against the dev database, with a local HTTP stand-in for the
// exit node so the wireguard peer removals can be observed.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { deleteOrgById } from "@server/lib/deleteOrg";
import {
    clientSitesAssociationsCache,
    db,
    exitNodes,
    newtSessions,
    newts,
    sites
} from "@server/db";
import { count, eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

const peerRemovals: string[] = [];
const exitNode = http.createServer((req, res) => {
    if (req.method === "DELETE" && req.url) {
        const pubKey = new URL(req.url, "http://localhost").searchParams.get(
            "public_key"
        );
        if (pubKey !== null) {
            peerRemovals.push(pubKey);
        }
    }
    req.resume();
    req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
    });
});

let orgId: string;
let exitNodeId: number;
const wgKeys = [testId("wg"), testId("wg")];
const newtIds = [testId("newt"), testId("newt")];
const newtSiteIds: number[] = [];
// No FK on clientId; a random one keeps clear of real association rows.
const clientId = 1_000_000_000 + Math.floor(Math.random() * 1_000_000);

before(async () => {
    await new Promise<void>((resolve) =>
        exitNode.listen(0, "127.0.0.1", resolve)
    );
    const port = (exitNode.address() as AddressInfo).port;

    [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "10.0.0.1",
            endpoint: "10.0.0.1:51820",
            publicKey: testId("exit-node-key"),
            listenPort: 51820,
            reachableAt: `http://127.0.0.1:${port}`,
            type: "wireguard"
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });

    orgId = await createTestOrg();

    for (const [i, pubKey] of wgKeys.entries()) {
        await db.insert(sites).values({
            orgId,
            niceId: `wg${i}`,
            name: `wg${i}`,
            pubKey,
            exitNodeId,
            type: "wireguard"
        });
    }
    for (const [i, newtId] of newtIds.entries()) {
        const [{ siteId }] = await db
            .insert(sites)
            .values({
                orgId,
                niceId: `newt${i}`,
                name: `newt${i}`,
                pubKey: testId("newt-pub"),
                publicKey: testId("newt-session"),
                type: "newt"
            })
            .returning({ siteId: sites.siteId });
        newtSiteIds.push(siteId);
        await db.insert(newts).values({
            newtId,
            secretHash: "h",
            dateCreated: "2026-01-01",
            siteId
        });
        await db.insert(newtSessions).values({
            sessionId: testId("newt-session"),
            newtId,
            expiresAt: 4102444800
        });
    }
    // A stale association-cache row pinned to one of the newt sites, the kind
    // cleanupSiteAssociations exists to clear.
    await db.insert(clientSitesAssociationsCache).values({
        clientId,
        siteId: newtSiteIds[0],
        isRelayed: false
    });
});

after(async () => {
    await new Promise<void>((resolve) => exitNode.close(() => resolve()));
    // Only does anything if the test failed part way.
    await db
        .delete(clientSitesAssociationsCache)
        .where(eq(clientSitesAssociationsCache.clientId, clientId));
    await db.delete(newts).where(inArray(newts.newtId, newtIds));
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
});

test("deleteOrgById cleans up every site, not just the first", async () => {
    const result = await deleteOrgById(orgId);

    assert.deepEqual(
        peerRemovals.slice().sort(),
        wgKeys.slice().sort(),
        "every wireguard site's peer must be removed from its exit node"
    );
    assert.deepEqual(
        result.deletedNewtIds.slice().sort(),
        newtIds.slice().sort(),
        "every newt id must be collected so all connectors get the terminate message"
    );

    const [sitesLeft] = await db
        .select({ count: count() })
        .from(sites)
        .where(eq(sites.orgId, orgId));
    assert.equal(sitesLeft.count, 0, "all site rows must be gone");

    const [newtsLeft] = await db
        .select({ count: count() })
        .from(newts)
        .where(inArray(newts.newtId, newtIds));
    assert.equal(newtsLeft.count, 0, "all newt rows must be gone");

    const [sessionsLeft] = await db
        .select({ count: count() })
        .from(newtSessions)
        .where(inArray(newtSessions.newtId, newtIds));
    assert.equal(sessionsLeft.count, 0, "all newt session rows must be gone");

    // cleanupSiteAssociations must run for newt sites (deleteSite.ts already
    // does this), so the stale association cache rows must be cleared.
    const [assocLeft] = await db
        .select({ count: count() })
        .from(clientSitesAssociationsCache)
        .where(eq(clientSitesAssociationsCache.siteId, newtSiteIds[0]));
    assert.equal(
        assocLeft.count,
        0,
        "newt site cleanup must clear clientSitesAssociationsCache rows"
    );
});

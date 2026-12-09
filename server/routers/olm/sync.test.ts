// sendOlmSyncMessage against the dev database. Sync only rebuilds the olm's own
// config; it must not push the client's peer back to the site newts, because
// it passes relay=false and would put relayed sites back on a direct endpoint.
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
import type { Olm } from "@server/db";
import { eq } from "drizzle-orm";
import { connectedClients } from "#dynamic/routers/ws";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { sendOlmSyncMessage } from "./sync";

let orgId: string;
let exitNodeId: number;
let clientId: number;
let siteId: number;
const newtId = testId("newt");
const olmId = testId("olm");
const sent: string[] = [];

before(async () => {
    [{ exitNodeId }] = await db
        .insert(exitNodes)
        .values({
            name: testId("exit-node"),
            address: "10.0.0.1/24",
            endpoint: "10.0.0.1:51820",
            publicKey: testId("exit-node-key"),
            listenPort: 51820,
            reachableAt: "http://127.0.0.1:1",
            type: "wireguard"
        })
        .returning({ exitNodeId: exitNodes.exitNodeId });
    orgId = await createTestOrg();
    [{ siteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: "s0",
            name: "s0",
            pubKey: testId("site-pub"),
            publicKey: testId("site-session"),
            endpoint: "203.0.113.5:51820",
            address: "100.90.128.1/24",
            exitNodeSubnet: "100.90.128.0/24",
            exitNodeId,
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
    await db.insert(newts).values({
        newtId,
        secretHash: "h",
        dateCreated: "2026-01-01",
        siteId
    });
    [{ clientId }] = await db
        .insert(clients)
        .values({
            orgId,
            exitNodeId,
            niceId: "c0",
            name: "c0",
            pubKey: testId("client-pub"),
            subnet: "100.90.129.2/30",
            type: "olm"
        })
        .returning({ clientId: clients.clientId });
    await db.insert(olms).values({
        olmId,
        secretHash: "h",
        dateCreated: "2026-01-01",
        clientId
    });
    // The site is relayed for this client.
    await db.insert(clientSitesAssociationsCache).values({
        clientId,
        siteId,
        isRelayed: true,
        endpoint: "198.51.100.7:41414",
        publicKey: testId("assoc-pub")
    });
    // A connected newt that records whatever is pushed to it.
    connectedClients.set(newtId, [
        {
            readyState: 1,
            send: (data: string) => sent.push(String(data))
        } as never
    ]);
});

after(async () => {
    connectedClients.delete(newtId);
    await db
        .delete(clientSitesAssociationsCache)
        .where(eq(clientSitesAssociationsCache.clientId, clientId));
    await db.delete(olms).where(eq(olms.olmId, olmId));
    await db.delete(clients).where(eq(clients.clientId, clientId));
    await db.delete(newts).where(eq(newts.newtId, newtId));
    if (orgId) await deleteTestOrg(orgId);
    if (exitNodeId) {
        await db.delete(exitNodes).where(eq(exitNodes.exitNodeId, exitNodeId));
    }
});

test("sync does not re-push the client's peer to the site newts", async () => {
    const [olm] = await db.select().from(olms).where(eq(olms.olmId, olmId));
    const [client] = await db
        .select()
        .from(clients)
        .where(eq(clients.clientId, clientId));
    await sendOlmSyncMessage(olm as Olm, client);
    // Peer pushes are fire-and-forget; give them time to land.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const peerMessages = sent.filter((m) => m.includes("newt/wg/peer"));
    assert.deepEqual(peerMessages, []);
});

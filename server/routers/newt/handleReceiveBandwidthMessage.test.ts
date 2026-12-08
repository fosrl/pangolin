import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { clients, db } from "@server/db";
import { inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import {
    flushBandwidthToDb,
    handleReceiveBandwidthMessage
} from "./handleReceiveBandwidthMessage";

let orgId: string;
const keys = [testId("key-a"), testId("key-b"), testId("key-c")];

before(async () => {
    orgId = await createTestOrg();
    await db.insert(clients).values([
        {
            orgId,
            niceId: testId("client-a"),
            name: "a",
            subnet: "100.90.128.1/32",
            type: "olm",
            pubKey: keys[0],
            megabytesIn: 5,
            megabytesOut: 7
        },
        {
            orgId,
            niceId: testId("client-b"),
            name: "b",
            subnet: "100.90.128.2/32",
            type: "olm",
            pubKey: keys[1]
            // bytesIn / bytesOut start as null
        },
        {
            orgId,
            niceId: testId("client-c"),
            name: "c",
            subnet: "100.90.128.3/32",
            type: "olm",
            pubKey: keys[2],
            megabytesIn: 1,
            megabytesOut: 1
        }
    ]);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

function send(
    bandwidthData: { publicKey: string; bytesIn: number; bytesOut: number }[]
) {
    return handleReceiveBandwidthMessage({
        message: { type: "newt/receive-bandwidth", data: { bandwidthData } }
    } as any);
}

test("one flush adds each client's own totals", async () => {
    await send([
        { publicKey: keys[0], bytesIn: 10, bytesOut: 20 },
        { publicKey: keys[1], bytesIn: 3, bytesOut: 4 },
        { publicKey: testId("no-such-key"), bytesIn: 1, bytesOut: 1 }
    ]);
    // A second report for the same key is summed before the flush.
    await send([{ publicKey: keys[0], bytesIn: 1, bytesOut: 2 }]);

    await flushBandwidthToDb();

    const rows = await db
        .select({
            pubKey: clients.pubKey,
            megabytesIn: clients.megabytesIn,
            megabytesOut: clients.megabytesOut,
            lastBandwidthUpdate: clients.lastBandwidthUpdate
        })
        .from(clients)
        .where(inArray(clients.pubKey, keys));
    const byKey = new Map(rows.map((r) => [r.pubKey, r]));

    // bytesIn from the peer goes to megabytesOut and bytesOut to megabytesIn.
    assert.equal(byKey.get(keys[0])!.megabytesOut, 7 + 11);
    assert.equal(byKey.get(keys[0])!.megabytesIn, 5 + 22);
    assert.equal(byKey.get(keys[1])!.megabytesOut, 3);
    assert.equal(byKey.get(keys[1])!.megabytesIn, 4);
    assert.ok(byKey.get(keys[0])!.lastBandwidthUpdate);

    // A client with no traffic in this flush is left alone.
    assert.equal(byKey.get(keys[2])!.megabytesOut, 1);
    assert.equal(byKey.get(keys[2])!.megabytesIn, 1);
    assert.equal(byKey.get(keys[2])!.lastBandwidthUpdate, null);
});

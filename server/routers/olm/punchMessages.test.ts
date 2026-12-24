import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPunchMessages, canPunch, type PunchRow } from "./punchMessages";

const row: PunchRow = {
    siteId: 1,
    siteEndpoint: "192.0.2.1:1000",
    newtId: "newt-1",
    clientId: 10,
    clientPubKey: "key-a",
    clientEndpoint: "198.51.100.1:2000",
    endpointPubKey: "key-a",
    olmId: "olm-a",
    isRelayed: true,
    isJitMode: false
};

test("a relayed pair with both endpoints known is punched", () => {
    assert.equal(canPunch(row), true);
});

test("direct and JIT pairs are not punched", () => {
    assert.equal(canPunch({ ...row, isRelayed: false }), false);
    assert.equal(canPunch({ ...row, isJitMode: true }), false);
});

test("a pair with a missing endpoint is not punched", () => {
    assert.equal(canPunch({ ...row, siteEndpoint: null }), false);
    assert.equal(canPunch({ ...row, clientEndpoint: "" }), false);
});

test("an endpoint from the client's previous session is not used", () => {
    assert.equal(canPunch({ ...row, endpointPubKey: "old-key" }), false);
});

test("each newt and olm gets one message holding all of its peers", () => {
    const messages = buildPunchMessages([
        row,
        { ...row, siteId: 2, newtId: "newt-2", siteEndpoint: "192.0.2.2:1000" },
        {
            ...row,
            clientId: 11,
            olmId: "olm-b",
            clientPubKey: "key-b",
            clientEndpoint: "198.51.100.2:2000"
        }
    ]);

    assert.deepEqual(messages, [
        {
            clientId: "newt-1",
            message: {
                type: "newt/wg/peer/punch",
                data: {
                    peers: [
                        { publicKey: "key-a", endpoint: "198.51.100.1:2000" },
                        { publicKey: "key-b", endpoint: "198.51.100.2:2000" }
                    ]
                }
            }
        },
        {
            clientId: "newt-2",
            message: {
                type: "newt/wg/peer/punch",
                data: {
                    peers: [
                        { publicKey: "key-a", endpoint: "198.51.100.1:2000" }
                    ]
                }
            }
        },
        {
            clientId: "olm-a",
            message: {
                type: "olm/wg/peer/punch",
                data: {
                    siteIds: [1, 2],
                    endpoints: ["192.0.2.1:1000", "192.0.2.2:1000"]
                }
            }
        },
        {
            clientId: "olm-b",
            message: {
                type: "olm/wg/peer/punch",
                data: { siteIds: [1], endpoints: ["192.0.2.1:1000"] }
            }
        }
    ]);
});

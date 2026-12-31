import { test } from "node:test";
import assert from "node:assert/strict";
import {
    buildPunchMessages,
    canPunch,
    canPunchIPv6,
    parseIPv6Endpoints,
    type PunchRow
} from "./punchMessages";

const row: PunchRow = {
    siteId: 1,
    siteEndpoint: "192.0.2.1:1000",
    siteLocalEndpoints: null,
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
            endpointPubKey: "key-b",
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

const ipv6Row: PunchRow = {
    ...row,
    siteLocalEndpoints: JSON.stringify([
        "192.168.1.2:1000",
        "[2606:4700::1]:1000"
    ])
};

test("IPv6 is only tried with sites that reported a public IPv6 address", () => {
    assert.equal(canPunchIPv6(ipv6Row), true);
    assert.equal(canPunchIPv6({ ...ipv6Row, isRelayed: false }), true);
    assert.equal(canPunchIPv6({ ...ipv6Row, isJitMode: true }), false);
    for (const siteLocalEndpoints of [
        null,
        "not json",
        "{}",
        '["192.168.1.2:1000", "[fd00::1]:1000", "[fe80::1]:1000", 5]'
    ]) {
        assert.equal(canPunchIPv6({ ...row, siteLocalEndpoints }), false);
    }
});

test("only public IPv6 endpoints are accepted from an olm, two at most", () => {
    assert.deepEqual(
        parseIPv6Endpoints([
            "[fd00::1]:1000",
            "[::1]:1000",
            "[::ffff:10.0.0.1]:1000",
            "192.0.2.1:1000",
            "[2606:4700::1]:0",
            "[2606:4700::1]:70000",
            "[2606:4700::1]",
            "example.com:1000",
            7,
            "[2606:4700::1]:1000",
            "[2606:4700::2]:1000",
            "[2606:4700::3]:1000"
        ]),
        ["[2606:4700::1]:1000", "[2606:4700::2]:1000"]
    );
    // Olms without IPv6 leave the field out
    assert.deepEqual(parseIPv6Endpoints(undefined), []);
});

test("a site punches both families of a relayed client, and only IPv6 of a direct one", () => {
    const client6 = "[2606:4700::9]:2000";
    const messages = buildPunchMessages(
        [
            ipv6Row,
            { ...ipv6Row, siteId: 2, newtId: "newt-2", isRelayed: false },
            { ...row, siteId: 3, newtId: "newt-3", isRelayed: false }
        ],
        [client6]
    );
    assert.deepEqual(
        messages.map(({ clientId, message }) => [clientId, message.data]),
        [
            [
                "newt-1",
                {
                    peers: [
                        { publicKey: "key-a", endpoint: "198.51.100.1:2000" },
                        { publicKey: "key-a", endpoint: client6 }
                    ]
                }
            ],
            ["newt-2", { peers: [{ publicKey: "key-a", endpoint: client6 }] }],
            ["olm-a", { siteIds: [1, 2], endpoints: ["192.0.2.1:1000", ""] }]
        ]
    );
});

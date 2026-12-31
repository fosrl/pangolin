import { test } from "node:test";
import assert from "node:assert/strict";
import { applyTcpRelay } from "./tcpRelay";

test("applyTcpRelay adds a passthrough router next to what is there", () => {
    const existing = { routers: { mine: {} }, services: { mine: {} } };
    const result = applyTcpRelay(
        { tcp: existing },
        { reachableAt: "http://gerbil:3004" },
        "websecure"
    );
    assert.deepEqual(result.tcp.routers, {
        mine: {},
        "gerbil-tcp-relay": {
            entryPoints: ["websecure"],
            rule: "HostSNI(`relay.gerbil.invalid`)",
            service: "gerbil-tcp-relay",
            tls: { passthrough: true }
        }
    });
    assert.deepEqual(
        result.tcp.services["gerbil-tcp-relay"].loadBalancer.servers,
        [{ address: "gerbil:8443" }]
    );
});

test("applyTcpRelay keeps the brackets of an IPv6 address", () => {
    const result = applyTcpRelay(
        {},
        { reachableAt: "http://[fd00::1]:3004" },
        "websecure"
    );
    assert.deepEqual(
        result.tcp.services["gerbil-tcp-relay"].loadBalancer.servers,
        [{ address: "[fd00::1]:8443" }]
    );
});

test("applyTcpRelay does nothing without an address for gerbil", () => {
    for (const exitNode of [
        undefined,
        { reachableAt: null },
        { reachableAt: "redis://node-1" },
        { reachableAt: "not a url" }
    ]) {
        assert.deepEqual(applyTcpRelay({}, exitNode, "websecure"), {});
    }
});

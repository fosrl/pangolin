import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RELAY_PORT, resolveRelayPort } from "./relayPort";

test("resolveRelayPort keeps a configured port", () => {
    assert.equal(resolveRelayPort(21821), 21821);
});

test("resolveRelayPort treats 0 as the default port", () => {
    assert.equal(resolveRelayPort(0), DEFAULT_RELAY_PORT);
    assert.equal(DEFAULT_RELAY_PORT, 21820);
});

test("resolveRelayPort treats a missing port as the default port", () => {
    assert.equal(resolveRelayPort(undefined), DEFAULT_RELAY_PORT);
    assert.equal(resolveRelayPort(null), DEFAULT_RELAY_PORT);
});

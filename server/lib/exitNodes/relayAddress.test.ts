import { test } from "node:test";
import assert from "node:assert/strict";
import { getRedisRelayName } from "./relayAddress";

test("getRedisRelayName reads the name from a redis:// reachableAt", () => {
    assert.equal(getRedisRelayName("redis://us-east-1-a"), "us-east-1-a");
    assert.equal(getRedisRelayName("redis://us-east-1-a/"), "us-east-1-a");
});

test("getRedisRelayName ignores http addresses and empty values", () => {
    assert.equal(getRedisRelayName("http://gerbil:3004"), null);
    assert.equal(getRedisRelayName("https://gerbil:3004"), null);
    assert.equal(getRedisRelayName("redis://"), null);
    assert.equal(getRedisRelayName(""), null);
    assert.equal(getRedisRelayName(null), null);
    assert.equal(getRedisRelayName(undefined), null);
});

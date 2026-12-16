import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalCache } from "./createLocalCache";
import cache from "./cache";

test("setIfAbsent lets only the first of concurrent callers claim a key", async () => {
    const results = await Promise.all(
        Array.from({ length: 5 }, () =>
            cache.setIfAbsent("setIfAbsent-test:claim", true, 60)
        )
    );
    assert.deepEqual(results, [true, false, false, false, false]);
    await cache.del("setIfAbsent-test:claim");
});

test("setIfAbsent does not overwrite the value already there", () => {
    const local = createLocalCache();
    assert.equal(local.setIfAbsent("k", "first", 60), true);
    assert.equal(local.setIfAbsent("k", "second", 60), false);
    assert.equal(local.get("k"), "first");
});

test("setIfAbsent refuses a claim that would never expire", () => {
    const local = createLocalCache();
    assert.throws(() => local.setIfAbsent("k", true, 0), RangeError);
    assert.throws(() => local.setIfAbsent("k", true, -1), RangeError);
    assert.equal(local.has("k"), false);
});

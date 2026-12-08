import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isAllowedByLists,
    MAX_MODEL_NAME_LENGTH,
    modelKeyMatches
} from "./aiModelKeyMatch";

test("matches * and ? and treats everything else literally", () => {
    assert.equal(modelKeyMatches("gpt-4", "gpt-4"), true);
    assert.equal(modelKeyMatches("gpt-4", "gpt-4o"), false);
    assert.equal(modelKeyMatches("gpt-*", "gpt-4o"), true);
    assert.equal(modelKeyMatches("gpt-?", "gpt-4"), true);
    assert.equal(modelKeyMatches("gpt-?", "gpt-4o"), false);
    assert.equal(modelKeyMatches("*", "meta/llama-3"), true);
    assert.equal(modelKeyMatches("a.b+(c)", "a.b+(c)"), true);
    assert.equal(modelKeyMatches("a.b", "axb"), false);
});

test("a pattern with many wildcards finishes quickly", () => {
    const model = "a".repeat(MAX_MODEL_NAME_LENGTH);
    const start = performance.now();
    assert.equal(modelKeyMatches("*a*a*a*a*a*a*a*a*b", model), false);
    assert.ok(performance.now() - start < 1000);
});

test("an over-long model name is not permitted", () => {
    const model = "a".repeat(MAX_MODEL_NAME_LENGTH + 1);
    assert.equal(isAllowedByLists(model, ["*"], []), false);
});

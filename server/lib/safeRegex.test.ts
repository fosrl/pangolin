import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isSafeRegex,
    MAX_REGEX_INPUT_LENGTH,
    safeRegexReplace,
    safeRegexTest
} from "./safeRegex";

test("a pattern that backtracks in RegExp finishes quickly", () => {
    const path = `/${"a".repeat(MAX_REGEX_INPUT_LENGTH - 2)}!`;
    const start = performance.now();
    assert.equal(safeRegexTest("^/(a+)+$", path), false);
    assert.equal(safeRegexReplace(path, "^/(a+)+$", "/x"), path);
    assert.ok(performance.now() - start < 1000);
});

test("matches like an unanchored RegExp", () => {
    assert.equal(safeRegexTest("/users/\\d+", "/api/users/42"), true);
    assert.equal(safeRegexTest("^/users/\\d+$", "/users/abc"), false);
});

test("refuses patterns and inputs it cannot run cheaply", () => {
    assert.equal(isSafeRegex("("), false);
    assert.equal(isSafeRegex("^/(?!api)"), false);
    assert.equal(isSafeRegex("(a)\\1"), false);
    assert.equal(isSafeRegex("a".repeat(1025)), false);
    assert.equal(isSafeRegex("[ab]{1000}[ab]{1000}"), false);
    assert.equal(
        safeRegexTest("a", "a".repeat(MAX_REGEX_INPUT_LENGTH + 1)),
        false
    );
});

test("replaces with the same syntax as String.replace", () => {
    const cases: [string, string, string][] = [
        ["/a/b/c", "^/a/(\\w+)", "/z/$1"],
        ["/a/b/c", "b", "[$&|$`|$'|$$]"],
        ["/a/b", "^/(x)?a", "/$1$2"],
        ["/user/7", "^/user/(?<id>\\d+)$", "/u/$<id>"],
        ["/user/7", "^/user/(\\d+)$", "/u/${1}"],
        ["/nomatch", "^/other$", "/x"]
    ];
    for (const [input, pattern, replacement] of cases) {
        assert.equal(
            safeRegexReplace(input, pattern, replacement),
            input.replace(new RegExp(pattern), replacement),
            `${pattern} -> ${replacement}`
        );
    }
});

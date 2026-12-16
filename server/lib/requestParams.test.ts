import { test } from "node:test";
import assert from "node:assert/strict";
import { parseId } from "./requestParams";

test("a plain positive integer is read as an ID", () => {
    assert.equal(parseId("1"), 1);
    assert.equal(parseId("1700"), 1700);
    assert.equal(parseId(42), 42);
});

test("spellings that parsers read differently are rejected", () => {
    const spellings = [
        "1e2",
        "57.07e2",
        ".5e1",
        "1000e-1",
        "1.0",
        "01",
        "0x10",
        "+1",
        " 1",
        "1 ",
        "1abc"
    ];
    for (const value of spellings) {
        assert.ok(Number.isNaN(parseId(value)), value);
    }
});

test("values that are not a positive safe integer are rejected", () => {
    const values = [
        undefined,
        null,
        "",
        "0",
        "-1",
        0,
        -1,
        1.5,
        NaN,
        "9007199254740993",
        ["1"]
    ];
    for (const value of values) {
        assert.ok(Number.isNaN(parseId(value)), String(value));
    }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { matchTargets } from "./matchTargets";

const row = (id: number, name: string | null = null) => ({ id, name });
const target: { name?: string; port: number } = { port: 1 };

test("named targets keep their rows when a target before them is removed", () => {
    const rows = [row(1, "a"), row(2, "b"), row(3, "c")];
    const { matches, unmatched } = matchTargets(
        [{ name: "a" }, { name: "c" }],
        rows
    );
    assert.deepEqual(
        matches.map((m) => m?.id),
        [1, 3]
    );
    assert.deepEqual(
        unmatched.map((m) => m.id),
        [2]
    );
});

test("unnamed targets are matched by position, with null keeping its row", () => {
    const rows = [row(1), row(2), row(3)];
    const { matches, unmatched } = matchTargets([{}, null, target], rows);
    assert.deepEqual(
        matches.map((m) => m?.id),
        [undefined, undefined, 3]
    );
    assert.deepEqual(unmatched, []);

    const shorter = matchTargets([target], rows);
    assert.deepEqual(
        shorter.unmatched.map((m) => m.id),
        [2, 3]
    );
});

test("naming existing unnamed targets updates their rows in place", () => {
    const rows = [row(1), row(2)];
    const { matches, unmatched } = matchTargets(
        [{ name: "a" }, { name: "b" }, { name: "c" }],
        rows
    );
    assert.deepEqual(
        matches.map((m) => m?.id),
        [1, 2, undefined]
    );
    assert.deepEqual(unmatched, []);
});

test("a new named target does not take a named row of another name", () => {
    const rows = [row(1, "a")];
    const { matches, unmatched } = matchTargets([{ name: "b" }], rows);
    assert.deepEqual(matches, [undefined]);
    assert.deepEqual(
        unmatched.map((m) => m.id),
        [1]
    );
});

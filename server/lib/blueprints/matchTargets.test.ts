import { test } from "node:test";
import assert from "node:assert/strict";
import { matchTargets } from "./matchTargets";

const row = (id: number, name: string | null = null, siteId = 1) => ({
    id,
    name,
    siteId
});
const named = (name: string, siteId = 1) => ({ name, siteId });
const unnamed = (siteId = 1) => ({ siteId });

test("named targets keep their rows when a target before them is removed", () => {
    const rows = [row(1, "a"), row(2, "b"), row(3, "c")];
    const { matches, unmatched } = matchTargets([named("a"), named("c")], rows);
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
    const { matches, unmatched } = matchTargets([null, null, unnamed()], rows);
    assert.deepEqual(
        matches.map((m) => m?.id),
        [undefined, undefined, 3]
    );
    assert.deepEqual(unmatched, []);

    const shorter = matchTargets([unnamed()], rows);
    assert.deepEqual(
        shorter.unmatched.map((m) => m.id),
        [2, 3]
    );
});

test("unnamed targets are still matched by position across sites", () => {
    const rows = [row(1, null, 1), row(2, null, 2)];
    const { matches } = matchTargets([unnamed(2), unnamed(2)], rows);
    assert.deepEqual(
        matches.map((m) => m?.id),
        [1, 2]
    );
});

test("naming existing unnamed targets updates their rows in place", () => {
    const rows = [row(1), row(2)];
    const { matches, unmatched } = matchTargets(
        [named("a"), named("b"), named("c")],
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
    const { matches, unmatched } = matchTargets([named("b")], rows);
    assert.deepEqual(matches, [undefined]);
    assert.deepEqual(
        unmatched.map((m) => m.id),
        [1]
    );
});

test("the same name on another site is a different target", () => {
    const rows = [row(1, "web", 1)];
    const { matches, unmatched } = matchTargets([named("web", 2)], rows);
    assert.deepEqual(matches, [undefined]);
    assert.deepEqual(
        unmatched.map((m) => m.id),
        [1]
    );
});

test("a named target does not adopt another site's unnamed row", () => {
    const rows = [row(1, null, 1), row(2, null, 2)];
    const { matches, unmatched } = matchTargets(
        [named("web", 2), unnamed(1)],
        rows
    );
    // The named target gets a new row; the unnamed one keeps position 0.
    assert.deepEqual(
        matches.map((m) => m?.id),
        [undefined, 1]
    );
    assert.deepEqual(
        unmatched.map((m) => m.id),
        [2]
    );
});

test("a named target with an unknown site matches nothing by name", () => {
    const rows = [row(1, "web", 1)];
    const { matches } = matchTargets([{ name: "web" }], rows);
    assert.deepEqual(matches, [undefined]);
});

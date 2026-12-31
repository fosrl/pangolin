import { test } from "node:test";
import assert from "node:assert/strict";
import { IncrementalRows, parseRowHashes } from "./incrementalRows";

type Row = {
    targetId: number;
    priority: number | null;
    rowHash: string;
    ip: string;
};

const row = (
    targetId: number,
    ip: string,
    priority: number | null = 100
): Row => ({ targetId, priority, ip, rowHash: `h-${ip}-${priority}` });

/** A table the reader queries, plus a second one its row reads can lag on. */
function setup(initial: Row[]) {
    const state = {
        table: initial,
        rowTable: null as Row[] | null,
        reads: [] as (number[] | null)[]
    };
    const reader = new IncrementalRows<Row>(
        async (known) => {
            const text = state.table
                .map((r) => `${r.targetId}:${r.rowHash}`)
                .sort()
                .join(",");
            return { fingerprint: text, text: text === known ? null : text };
        },
        async (ids) => {
            state.reads.push(ids);
            return (state.rowTable ?? state.table).filter(
                (r) => ids === null || ids.includes(r.targetId)
            );
        }
    );
    return { state, reader };
}

const ips = (rows: Row[]) => rows.map((r) => r.ip);

test("unchanged rows are not read again", async () => {
    const { state, reader } = setup([row(1, "a"), row(2, "b")]);
    assert.deepEqual(ips(await reader.read()), ["a", "b"]);
    assert.deepEqual(ips(await reader.read()), ["a", "b"]);
    assert.deepEqual(state.reads, [[1, 2]]);
});

test("only changed and added targets are read, removed ones drop out", async () => {
    const { state, reader } = setup([row(1, "a"), row(2, "b"), row(3, "c")]);
    await reader.read();
    state.table = [row(1, "a"), row(2, "b2"), row(4, "d")];
    assert.deepEqual(ips(await reader.read()), ["a", "b2", "d"]);
    assert.deepEqual(state.reads[1], [2, 4]);
});

test("removing a target needs no row read", async () => {
    const { state, reader } = setup([row(1, "a"), row(2, "b")]);
    await reader.read();
    state.table = [row(2, "b")];
    assert.deepEqual(ips(await reader.read()), ["b"]);
    assert.equal(state.reads.length, 1);
});

test("rows from a lagging replica are read again on the next cycle", async () => {
    const { state, reader } = setup([row(1, "old")]);
    await reader.read();
    state.rowTable = state.table;
    state.table = [row(1, "new")];
    assert.deepEqual(ips(await reader.read()), ["old"]);
    state.rowTable = null;
    assert.deepEqual(ips(await reader.read()), ["new"]);
});

test("a target missing from the row read is picked up later", async () => {
    const { state, reader } = setup([row(1, "a")]);
    await reader.read();
    state.rowTable = state.table;
    state.table = [row(1, "a"), row(2, "b")];
    assert.deepEqual(ips(await reader.read()), ["a"]);
    state.rowTable = null;
    assert.deepEqual(ips(await reader.read()), ["a", "b"]);
});

test("a failed row read keeps the previous state", async () => {
    let fail = false;
    let hash = "x";
    const reader = new IncrementalRows<Row>(
        async (known) => ({
            fingerprint: hash,
            text: known === hash ? null : `1:${hash}`
        }),
        async () => {
            if (fail) throw new Error("connection lost");
            return [{ targetId: 1, priority: 1, rowHash: hash, ip: hash }];
        }
    );
    await reader.read();
    hash = "y";
    fail = true;
    await assert.rejects(reader.read(), /connection lost/);
    fail = false;
    assert.deepEqual(ips(await reader.read()), ["y"]);
});

test("rows come back by priority, nulls first, then target", async () => {
    const { reader } = setup([
        row(1, "low", 1),
        row(2, "high", 200),
        row(4, "tie2", 50),
        row(3, "tie1", 50),
        row(5, "none", null)
    ]);
    assert.deepEqual(ips(await reader.read()), [
        "none",
        "high",
        "tie1",
        "tie2",
        "low"
    ]);
});

test("a target with two rows changes when either does", async () => {
    const { state, reader } = setup([row(1, "a"), row(1, "b")]);
    assert.equal((await reader.read()).length, 2);
    state.table = [row(1, "a"), row(1, "c")];
    assert.deepEqual(ips(await reader.read()), ["a", "c"]);
});

test("many changes at once are read in one go", async () => {
    const { state, reader } = setup(
        Array.from({ length: 501 }, (_, i) => row(i + 1, `t${i}`))
    );
    assert.equal((await reader.read()).length, 501);
    assert.deepEqual(state.reads, [null]);
});

test("an empty list has no targets", () => {
    assert.equal(parseRowHashes("").size, 0);
});

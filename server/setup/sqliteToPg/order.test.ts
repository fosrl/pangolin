import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDrizzleCatalog } from "./catalog";
import { topologicalOrder } from "./order";
import type { Catalog, TableMeta } from "./types";

function table(name: string, ...parents: string[]): TableMeta {
    return {
        name,
        columns: [],
        primaryKey: [],
        uniques: [],
        foreignKeys: parents.map((parent) => ({
            columns: [`${parent}Id`],
            refTable: parent,
            refColumns: ["id"]
        }))
    };
}

function catalog(...tables: TableMeta[]): Catalog {
    return new Map(tables.map((entry) => [entry.name, entry]));
}

function cycleError(cycle: string) {
    return { message: `foreign key cycle: ${cycle}` };
}

test("orders parents before children", () => {
    const tables = [
        table("alpha", "zulu", "mike"),
        table("zulu"),
        table("bravo"),
        table("mike", "zulu")
    ];
    const expected = ["zulu", "mike", "alpha", "bravo"];
    assert.deepEqual(topologicalOrder(catalog(...tables)), expected);
    assert.deepEqual(topologicalOrder(catalog(...tables.reverse())), expected);
});

test("orders independent parents by name", () => {
    assert.deepEqual(
        topologicalOrder(
            catalog(
                table("alpha", "zulu", "bravo"),
                table("zulu"),
                table("bravo")
            )
        ),
        ["bravo", "zulu", "alpha"]
    );
});

test("throws and names the tables of a cycle", () => {
    assert.throws(
        () =>
            topologicalOrder(
                catalog(
                    table("a", "b"),
                    table("b", "c"),
                    table("c", "d"),
                    table("d", "b")
                )
            ),
        cycleError("b -> c -> d -> b")
    );
});

test("throws on a self reference", () => {
    assert.throws(
        () => topologicalOrder(catalog(table("a", "a"))),
        cycleError("a -> a")
    );
});

test("throws on a reference to an unknown table", () => {
    assert.throws(() => topologicalOrder(catalog(table("a", "gone"))), {
        message: "a references unknown table gone"
    });
});

test("orders all real pg tables", () => {
    const real = loadDrizzleCatalog("pg");
    const order = topologicalOrder(real);
    assert.equal(order.length, real.size);
    assert.deepEqual([...order].sort(), [...real.keys()].sort());
    let edges = 0;
    for (const entry of real.values()) {
        for (const { refTable } of entry.foreignKeys) {
            assert.ok(
                order.indexOf(refTable) < order.indexOf(entry.name),
                `${refTable} must come before ${entry.name}`
            );
            edges++;
        }
    }
    assert.ok(edges > 0);
});

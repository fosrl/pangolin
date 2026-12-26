import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import {
    getTableConfig,
    pgTable,
    text,
    uniqueIndex
} from "drizzle-orm/pg-core";
import { distinctTables, tableMeta } from "./catalog";

test("keeps a table that two modules export only once", () => {
    const table = pgTable("a", { id: text("id") });
    assert.deepEqual(distinctTables([table, table]), [table]);
});

test("throws when two different tables share a database name", () => {
    const first = pgTable("a", { id: text("id") });
    const second = pgTable("a", { other: text("other") });
    assert.throws(() => distinctTables([first, second]), {
        message: "two different tables are named a"
    });
});

test("throws for a unique index on an expression", () => {
    const table = pgTable("a", { name: text("name") }, (t) => [
        uniqueIndex("a_name_uniq").on(sql`lower(${t.name})`)
    ]);
    assert.throws(() => tableMeta(getTableConfig(table)), {
        message: "unsupported unique index expression on a"
    });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import {
    introspectPg,
    introspectSqlite,
    readSourceCounts,
    readSqliteSequences,
    readTargetCounts
} from "./introspect";
import { columnKey, type Catalog, type TableMeta } from "./types";

type Row = Record<string, unknown>;
type Answer = (sql: string, parameter?: string) => Row[];

// Every statement is answered from its text, nothing else exists.
function source(answer: Answer): Database {
    return {
        prepare: (sql: string) => ({
            all: (parameter?: string) => answer(sql, parameter),
            get: (parameter?: string) => answer(sql, parameter)[0]
        })
    } as unknown as Database;
}

function unexpected(sql: string): never {
    throw new Error(`unexpected statement: ${sql}`);
}

function column(name: string, pk = 0, extra: Row = {}): Row {
    return {
        name,
        type: "INTEGER",
        notnull: 0,
        dflt_value: null,
        pk,
        hidden: 0,
        ...extra
    };
}

function sqlite(
    tables: Record<string, { sql?: string; columns: Row[]; keys?: Row[] }>
): Database {
    return source((sql, name) => {
        if (sql.includes("FROM sqlite_master")) {
            return Object.entries(tables).map(([table, { sql = "" }]) => ({
                name: table,
                sql
            }));
        }
        if (sql.includes("pragma_table_xinfo")) {
            return tables[name!].columns;
        }
        if (sql.includes("pragma_foreign_key_list")) {
            return tables[name!].keys ?? [];
        }
        return unexpected(sql);
    });
}

test("sqlite columns keep name, type, flags and include generated ones", () => {
    const catalog = introspectSqlite(
        sqlite({
            a: {
                sql: "CREATE TABLE a (id integer PRIMARY KEY AUTOINCREMENT)",
                columns: [
                    column("id", 1, { notnull: 1 }),
                    column('we"ird', 0, {
                        type: "VARCHAR(5)",
                        dflt_value: "'x'"
                    }),
                    column("shadow", 0, { hidden: 1 }),
                    column("virtualSum", 0, { hidden: 2 }),
                    column("storedSum", 0, { hidden: 3 })
                ]
            }
        })
    );
    const table = catalog.get("a")!;
    assert.deepEqual(
        table.columns.map(({ name }) => name),
        ["id", 'we"ird', "virtualSum", "storedSum"]
    );
    assert.deepEqual(table.columns[0], {
        name: "id",
        type: "integer",
        notNull: true,
        hasDefault: false,
        autoIncrement: true
    });
    assert.deepEqual(table.columns[1], {
        name: 'we"ird',
        type: "varchar(5)",
        notNull: false,
        hasDefault: true,
        autoIncrement: false
    });
});

test("sqlite composite keys are grouped, ordered and resolved", () => {
    const key = (id: number, table: string, from: string, to: string | null) =>
        ({ id, refTable: table, column: from, refColumn: to }) as Row;
    const catalog = introspectSqlite(
        sqlite({
            // read before its parent, whose primary key it names implicitly
            child: {
                columns: [column("x"), column("y"), column("z")],
                keys: [
                    key(0, "parent", "y", null),
                    key(0, "parent", "x", null),
                    key(1, "other", "z", "id")
                ]
            },
            parent: {
                columns: [column("a", 2), column("b", 1)]
            }
        })
    );
    assert.deepEqual(catalog.get("parent")!.primaryKey, ["b", "a"]);
    assert.deepEqual(catalog.get("child")!.foreignKeys, [
        { columns: ["y", "x"], refTable: "parent", refColumns: ["b", "a"] },
        { columns: ["z"], refTable: "other", refColumns: ["id"] }
    ]);
});

test("a large sqlite sequence keeps every digit", () => {
    const db = source((sql) => {
        if (sql.includes("FROM sqlite_master")) {
            return [{ 1: 1 }];
        }
        assert.match(sql, /CAST\(seq AS TEXT\)/);
        return [{ name: "a", seq: "9007199254740993" }];
    });
    assert.deepEqual([...readSqliteSequences(db)], [["a", 9007199254740993n]]);
});

test("a source without sqlite_sequence has no sequences", () => {
    const db = source((sql) =>
        sql.includes("FROM sqlite_master") ? [] : unexpected(sql)
    );
    assert.equal(readSqliteSequences(db).size, 0);
});

function tables(spec: Record<string, string[]>): Catalog {
    return new Map(
        Object.entries(spec).map(([name, columns]) => [
            name,
            {
                name,
                columns: columns.map((entry) => ({ name: entry })),
                primaryKey: [],
                uniques: [],
                foreignKeys: []
            } as unknown as TableMeta
        ])
    );
}

test("source counts land on their own table and column", () => {
    const statements: string[] = [];
    const db = source((sql) => {
        statements.push(sql);
        return sql.includes('FROM "a"')
            ? [{ n: 9, c0: 7, c1: 5 }]
            : [{ n: 2, c0: 1 }];
    });
    const { rowCounts, nonNullCounts } = readSourceCounts(
        db,
        tables({ a: ["id", 'we"ird'], 'b"c': ["id"] })
    );
    assert.deepEqual(
        [...rowCounts],
        [
            ["a", 9],
            ['b"c', 2]
        ]
    );
    assert.deepEqual(
        [...nonNullCounts],
        [
            [columnKey("a", "id"), 7],
            [columnKey("a", 'we"ird'), 5],
            [columnKey('b"c', "id"), 1]
        ]
    );
    assert.match(
        statements[0],
        /count\("id"\) AS c0, count\("we""ird"\) AS c1/
    );
    assert.match(statements[1], /FROM "b""c"/);
});

test("only the rows of a skipped table are counted", () => {
    const statements: string[] = [];
    const db = source((sql) => {
        statements.push(sql);
        return [{ n: 3, c0: 3 }];
    });
    const { rowCounts, nonNullCounts } = readSourceCounts(
        db,
        tables({ log: ["id", "payload"] }),
        ["log"]
    );
    assert.deepEqual([...rowCounts], [["log", 3]]);
    assert.deepEqual([...nonNullCounts], []);
    assert.match(statements[0], /^SELECT count\(\*\) AS n\s+FROM "log"$/);
});

function target(answer: (sql: string) => Row[]): Client {
    return {
        query: async (sql: string) => ({ rows: answer(sql) })
    } as unknown as Client;
}

test("target counts are read per table", async () => {
    const client = target((sql) => [
        { n: sql.includes('public."a""b"') ? "3" : "0" }
    ]);
    assert.deepEqual(
        [...(await readTargetCounts(client, tables({ 'a"b': [], c: [] })))],
        [
            ['a"b', 3],
            ["c", 0]
        ]
    );
});

test("pg rows become columns, keys and partial or expression uniques", async () => {
    const pgColumn = (table: string, name: string, extra: Row = {}) => ({
        table_name: table,
        column_name: name,
        data_type: "integer",
        is_nullable: "YES",
        column_default: null,
        is_identity: "NO",
        character_maximum_length: null,
        ...extra
    });
    const client = target((sql) => {
        if (sql.includes("information_schema.columns")) {
            return [
                pgColumn("a", "id", {
                    is_nullable: "NO",
                    column_default: "nextval('a_id_seq'::regclass)"
                }),
                pgColumn("a", "identity", { is_identity: "YES" }),
                pgColumn("a", "name", {
                    data_type: "character varying",
                    column_default: "'x'::text",
                    character_maximum_length: 12
                }),
                pgColumn("p", "x")
            ];
        }
        if (sql.includes("pg_constraint")) {
            return [
                {
                    table_name: "a",
                    contype: "f",
                    ref_table: "p",
                    columns: ["name", "id"],
                    ref_columns: ["y", "x"]
                },
                {
                    table_name: "a",
                    contype: "p",
                    ref_table: null,
                    columns: ["id", "name"],
                    ref_columns: []
                },
                // a partitioned or otherwise unlisted relation
                { table_name: "gone", contype: "p", columns: ["x"] }
            ];
        }
        if (sql.includes("pg_index")) {
            return [
                {
                    table_name: "a",
                    columns: ["name"],
                    predicate: "(id = 1)",
                    is_unique: true,
                    is_primary: false
                },
                {
                    table_name: "a",
                    columns: ["(expression)", "id"],
                    predicate: null,
                    is_unique: true,
                    is_primary: false
                },
                {
                    table_name: "a",
                    columns: ["id", "name"],
                    predicate: null,
                    is_unique: true,
                    is_primary: true
                },
                {
                    table_name: "a",
                    columns: ["name", "identity"],
                    predicate: null,
                    is_unique: false,
                    is_primary: false
                }
            ];
        }
        return unexpected(sql);
    });
    const catalog = await introspectPg(client);
    assert.deepEqual([...catalog.keys()], ["a", "p"]);
    assert.deepEqual(catalog.get("a"), {
        name: "a",
        columns: [
            {
                name: "id",
                type: "integer",
                notNull: true,
                hasDefault: true,
                autoIncrement: true
            },
            {
                name: "identity",
                type: "integer",
                notNull: false,
                hasDefault: false,
                autoIncrement: true
            },
            {
                name: "name",
                type: "character varying",
                notNull: false,
                hasDefault: true,
                autoIncrement: false,
                maxLength: 12
            }
        ],
        primaryKey: ["id", "name"],
        uniques: [
            { columns: ["name"], where: "(id = 1)" },
            { columns: ["(expression)", "id"] }
        ],
        // every btree index, without expressions
        indexes: [["name"], ["id"], ["id", "name"], ["name", "identity"]],
        foreignKeys: [
            { columns: ["name", "id"], refTable: "p", refColumns: ["y", "x"] }
        ]
    });
});

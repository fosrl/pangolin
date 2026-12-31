import { test } from "node:test";
import assert from "node:assert/strict";
import { compareCatalogs } from "./compare";
import type { Catalog, ColumnMeta, Dialect, TableMeta } from "./types";

function column(
    dialect: Dialect,
    name: string,
    overrides: Partial<ColumnMeta> = {}
): ColumnMeta {
    return {
        name,
        type: dialect === "pg" ? "PgText" : "SQLiteText",
        notNull: false,
        hasDefault: false,
        autoIncrement: false,
        ...overrides
    };
}

function table(
    name: string,
    columns: ColumnMeta[],
    overrides: Partial<TableMeta> = {}
): TableMeta {
    return {
        name,
        columns,
        primaryKey: [],
        uniques: [],
        foreignKeys: [],
        ...overrides
    };
}

function catalog(...tables: TableMeta[]): Catalog {
    return new Map(tables.map((entry) => [entry.name, entry]));
}

const parent = {
    columns: ["parentId"],
    refTable: "parents",
    refColumns: ["id"]
};

test("reports nothing for equal catalogs", () => {
    const build = (dialect: Dialect) =>
        catalog(
            table("a", [column(dialect, "parentId")], {
                primaryKey: ["parentId"],
                foreignKeys: [parent]
            })
        );
    assert.deepEqual(compareCatalogs(build("pg"), build("sqlite")), []);
});

test("reports tables that exist on one side only", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("onlyPg", [])),
            catalog(table("onlySqlite", []))
        ),
        [
            { kind: "tableOnlyPg", table: "onlyPg" },
            { kind: "tableOnlySqlite", table: "onlySqlite" }
        ]
    );
});

test("reports columns and foreign keys that exist on one side only", () => {
    const pg = catalog(
        table("a", [column("pg", "extra")], {
            foreignKeys: [{ ...parent, columns: ["extra"] }]
        })
    );
    const sqlite = catalog(
        table("a", [column("sqlite", "parentId")], { foreignKeys: [parent] })
    );
    assert.deepEqual(compareCatalogs(pg, sqlite), [
        { kind: "columnOnlyPg", table: "a", column: "extra" },
        { kind: "columnOnlySqlite", table: "a", column: "parentId" },
        {
            kind: "foreignKeyOnlyPg",
            table: "a",
            column: "extra",
            detail: "references parents (id)"
        },
        {
            kind: "foreignKeyOnlySqlite",
            table: "a",
            column: "parentId",
            detail: "references parents (id)"
        }
    ]);
});

function compareForeignKeys(sqliteKey: typeof parent) {
    const build = (dialect: Dialect, key: typeof parent) =>
        catalog(
            table("a", [column(dialect, "parentId")], { foreignKeys: [key] })
        );
    return compareCatalogs(build("pg", parent), build("sqlite", sqliteKey));
}

function foreignKeyDifferences(sqliteDetail: string) {
    const shared = { table: "a", column: "parentId" };
    return [
        {
            kind: "foreignKeyOnlyPg",
            ...shared,
            detail: "references parents (id)"
        },
        { kind: "foreignKeyOnlySqlite", ...shared, detail: sqliteDetail }
    ];
}

test("tells foreign keys apart by the referenced table", () => {
    assert.deepEqual(
        compareForeignKeys({ ...parent, refTable: "others" }),
        foreignKeyDifferences("references others (id)")
    );
});

test("tells foreign keys apart by the referenced columns", () => {
    assert.deepEqual(
        compareForeignKeys({ ...parent, refColumns: ["key"] }),
        foreignKeyDifferences("references parents (key)")
    );
});

test("reports which side declares NOT NULL and autoincrement", () => {
    const pg = catalog(
        table("a", [
            column("pg", "required", { notNull: true }),
            column("pg", "id")
        ])
    );
    const sqlite = catalog(
        table("a", [
            column("sqlite", "required"),
            column("sqlite", "id", { autoIncrement: true })
        ])
    );
    assert.deepEqual(compareCatalogs(pg, sqlite), [
        {
            kind: "notNull",
            table: "a",
            column: "required",
            detail: "only in pg"
        },
        {
            kind: "autoIncrement",
            table: "a",
            column: "id",
            detail: "only in sqlite"
        }
    ]);
});

test("reports a differing primary key with both sides", () => {
    const pg = catalog(table("a", [], { primaryKey: ["x", "y"] }));
    const sqlite = catalog(table("a", []));
    assert.deepEqual(compareCatalogs(pg, sqlite), [
        { kind: "primaryKey", table: "a", detail: "pg (x, y), sqlite ()" }
    ]);
});

test("ignores the column order of a primary key", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [], { primaryKey: ["x", "y"] })),
            catalog(table("a", [], { primaryKey: ["y", "x"] }))
        ),
        []
    );
});

test("ignores the column order of a unique", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [], { uniques: [{ columns: ["x", "y"] }] })),
            catalog(table("a", [], { uniques: [{ columns: ["y", "x"] }] }))
        ),
        []
    );
});

test("reports uniques that exist on one side only", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [], { uniques: [{ columns: ["x", "y"] }] })),
            catalog(table("a", [], { uniques: [{ columns: ["z"] }] }))
        ),
        [
            { kind: "uniqueOnlyPg", table: "a", detail: "(x, y)" },
            { kind: "uniqueOnlySqlite", table: "a", detail: "(z)" }
        ]
    );
});

test("tells uniques apart by their predicate", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(
                table("a", [], {
                    uniques: [{ columns: ["x"], where: "kind = 'user'" }]
                })
            ),
            catalog(table("a", [], { uniques: [{ columns: ["x"] }] }))
        ),
        [
            {
                kind: "uniqueOnlyPg",
                table: "a",
                detail: "(x) where kind = 'user'"
            },
            { kind: "uniqueOnlySqlite", table: "a", detail: "(x)" }
        ]
    );
});

test("leaves a unique to the primary key difference that covers it", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [], { primaryKey: ["x", "y"] })),
            catalog(table("a", [], { uniques: [{ columns: ["y", "x"] }] }))
        ),
        [{ kind: "primaryKey", table: "a", detail: "pg (x, y), sqlite ()" }]
    );
});

test("reports a partial unique although a primary key has its columns", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [], { primaryKey: ["x"] })),
            catalog(
                table("a", [], {
                    uniques: [{ columns: ["x"], where: "kind = 'user'" }]
                })
            )
        ),
        [
            { kind: "primaryKey", table: "a", detail: "pg (x), sqlite ()" },
            {
                kind: "uniqueOnlySqlite",
                table: "a",
                detail: "(x) where kind = 'user'"
            }
        ]
    );
});

test("reports a unique on one side although both share that primary key", () => {
    const shared = { primaryKey: ["x"] };
    assert.deepEqual(
        compareCatalogs(
            catalog(
                table("a", [], { ...shared, uniques: [{ columns: ["x"] }] })
            ),
            catalog(table("a", [], shared))
        ),
        [{ kind: "uniqueOnlyPg", table: "a", detail: "(x)" }]
    );
});

test("reports an unknown pair with table and column", () => {
    assert.deepEqual(
        compareCatalogs(
            catalog(table("a", [column("pg", "at", { type: "PgTimestamp" })])),
            catalog(table("a", [column("sqlite", "at")]))
        ),
        [
            {
                kind: "typePair",
                table: "a",
                column: "at",
                detail: "pair PgTimestamp -> SQLiteText has no mapping"
            }
        ]
    );
});

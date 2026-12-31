import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import type { Database } from "better-sqlite3";
import {
    checkRequiredColumns,
    checkSchema,
    checkSourceVersion,
    LAST_SCRIPT_VERSION,
    planCopy,
    type Finding
} from "./preflight";
import {
    columnKey,
    ERROR_CODES,
    type Catalog,
    type ColumnKind,
    type ColumnMeta,
    type TableMeta
} from "./types";

function column(
    name: string,
    type: string,
    overrides: Partial<ColumnMeta> = {}
): ColumnMeta {
    return {
        name,
        type,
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

// Catalogs as Drizzle describes them ("expected") and as a database does.
const drizzlePg = (name: string, ...columns: string[]) =>
    table(
        name,
        columns.map((entry) => column(entry, "PgText"))
    );
const drizzleSqlite = (name: string, ...columns: string[]) =>
    table(
        name,
        columns.map((entry) => column(entry, "SQLiteText"))
    );
const live = (name: string, ...columns: string[]) =>
    table(
        name,
        columns.map((entry) => column(entry, "text"))
    );

function codes(findings: Finding[]) {
    return findings.map(({ code, severity, table, column }) => ({
        code,
        severity,
        table,
        ...(column !== undefined && { column })
    }));
}

type PlanInput = Parameters<typeof planCopy>[0];

// Every shared column is "text", every table and column is empty by default.
function input(
    overrides: Partial<PlanInput> & Pick<PlanInput, "pgLive" | "sqliteLive">
): PlanInput {
    const kinds = new Map<string, ColumnKind>();
    const rowCounts = new Map<string, number>();
    const nonNullCounts = new Map<string, number>();
    for (const entry of overrides.sqliteLive.values()) {
        rowCounts.set(entry.name, 0);
        for (const { name } of entry.columns) {
            nonNullCounts.set(columnKey(entry.name, name), 0);
        }
    }
    for (const entry of overrides.pgLive.values()) {
        for (const { name } of entry.columns) {
            kinds.set(columnKey(entry.name, name), "text");
        }
    }
    return {
        pgExpected: overrides.pgLive,
        kinds,
        rowCounts,
        nonNullCounts,
        skipTables: [],
        acceptLoss: [],
        ...overrides
    };
}

test("missing source column is an error", () => {
    const findings = checkSchema(
        catalog(drizzleSqlite("a", "id", "name")),
        catalog(live("a", "id")),
        "sqlite"
    );
    assert.deepEqual(codes(findings), [
        {
            code: "MISSING_COLUMN",
            severity: "error",
            table: "a",
            column: "name"
        }
    ]);
});

test("missing target column is an error", () => {
    const findings = checkSchema(
        catalog(drizzlePg("a", "id", "name"), drizzlePg("b", "id")),
        catalog(live("a", "id")),
        "pg"
    );
    assert.deepEqual(codes(findings), [
        {
            code: "MISSING_COLUMN",
            severity: "error",
            table: "a",
            column: "name"
        },
        { code: "MISSING_TABLE", severity: "error", table: "b" }
    ]);
});

test("extra live tables and columns are warnings", () => {
    const findings = checkSchema(
        catalog(drizzleSqlite("a", "id")),
        catalog(live("a", "id", "old"), live("legacy", "id")),
        "sqlite"
    );
    assert.deepEqual(codes(findings), [
        {
            code: "EXTRA_COLUMN",
            severity: "warning",
            table: "a",
            column: "old"
        },
        { code: "EXTRA_TABLE", severity: "warning", table: "legacy" }
    ]);
});

test("extra tables and columns in the pg target are errors", () => {
    const findings = checkSchema(
        catalog(drizzlePg("a", "id")),
        catalog(live("a", "id", "old"), live("legacy", "id")),
        "pg"
    );
    assert.deepEqual(
        codes(findings).filter(({ code }) => code.startsWith("EXTRA_")),
        [
            {
                code: "EXTRA_COLUMN",
                severity: "error",
                table: "a",
                column: "old"
            },
            { code: "EXTRA_TABLE", severity: "error", table: "legacy" }
        ]
    );
});

test("the journal and sqlite bookkeeping tables are never compared", () => {
    const names = [
        "versionMigrations",
        "sqlite_sequence",
        "sqlite_stat1",
        "__drizzle_migrations"
    ];
    const findings = checkSchema(
        catalog(drizzleSqlite("versionMigrations", "version")),
        catalog(...names.map((name) => live(name, "x"))),
        "sqlite"
    );
    assert.deepEqual(findings, []);
});

test("differing pg column type is TYPE_MISMATCH", () => {
    const findings = checkSchema(
        catalog(
            table("a", [
                column("id", "PgSerial"),
                column("big", "PgBigInt53"),
                column("name", "PgVarchar", { maxLength: 10 }),
                column("short", "PgVarchar", { maxLength: 10 })
            ])
        ),
        catalog(
            table("a", [
                column("id", "integer"),
                column("big", "integer"),
                column("name", "character varying", { maxLength: 10 }),
                column("short", "character varying", { maxLength: 5 })
            ])
        ),
        "pg"
    );
    assert.deepEqual(codes(findings), [
        { code: "TYPE_MISMATCH", severity: "error", table: "a", column: "big" },
        {
            code: "TYPE_MISMATCH",
            severity: "error",
            table: "a",
            column: "short"
        }
    ]);
});

test("differing sqlite affinity is a warning", () => {
    const findings = checkSchema(
        catalog(
            table("a", [
                column("flag", "SQLiteBoolean"),
                column("name", "SQLiteText"),
                column("count", "SQLiteInteger")
            ])
        ),
        catalog(
            table("a", [
                column("flag", "integer"),
                column("name", "varchar(20)"),
                column("count", "text")
            ])
        ),
        "sqlite"
    );
    assert.deepEqual(codes(findings), [
        {
            code: "TYPE_MISMATCH",
            severity: "warning",
            table: "a",
            column: "count"
        }
    ]);
});

test("an unknown drizzle column class is not compared silently", () => {
    assert.throws(
        () =>
            checkSchema(
                catalog(table("a", [column("id", "PgUuid")])),
                catalog(live("a", "id")),
                "pg"
            ),
        /a\.id: no database type for PgUuid/
    );
});

test("nullability and primary key deviations are errors in pg only", () => {
    const run = (dialect: "pg" | "sqlite") => {
        const type = dialect === "pg" ? "PgText" : "SQLiteText";
        return codes(
            checkSchema(
                catalog(
                    table("a", [column("id", type, { notNull: true })], {
                        primaryKey: ["id"]
                    })
                ),
                catalog(live("a", "id")),
                dialect
            )
        );
    };
    for (const [dialect, severity] of [
        ["pg", "error"],
        ["sqlite", "warning"]
    ] as const) {
        assert.deepEqual(run(dialect), [
            {
                code: "NOT_NULL_MISMATCH",
                severity,
                table: "a",
                column: "id"
            },
            { code: "PRIMARY_KEY_MISMATCH", severity, table: "a" }
        ]);
    }
});

const uniqueColumns = ["x", "y", "z"];

function pgUniques(
    expected: TableMeta["uniques"],
    actual: TableMeta["uniques"]
) {
    const expectedTable = drizzlePg("a", ...uniqueColumns);
    const liveTable = live("a", ...uniqueColumns);
    return codes(
        checkSchema(
            catalog({ ...expectedTable, uniques: expected }),
            catalog({ ...liveTable, uniques: actual }),
            "pg"
        )
    );
}

test("uniques match by column list and by being partial", () => {
    assert.deepEqual(
        pgUniques(
            [{ columns: ["x", "y"] }, { columns: ["z"], where: `"a"."x" = 1` }],
            [{ columns: ["y", "x"] }, { columns: ["z"], where: "(x = 1)" }]
        ),
        []
    );
});

test("a live unique nobody expects is UNEXPECTED_UNIQUE", () => {
    assert.deepEqual(pgUniques([], [{ columns: ["x"] }]), [
        { code: "UNEXPECTED_UNIQUE", severity: "error", table: "a" }
    ]);
});

test("a full live unique does not match an expected partial one", () => {
    assert.deepEqual(
        pgUniques(
            [{ columns: ["x"], where: `"a"."y" = 1` }],
            [{ columns: ["x"] }]
        ),
        [
            { code: "UNEXPECTED_UNIQUE", severity: "error", table: "a" },
            { code: "MISSING_UNIQUE", severity: "warning", table: "a" }
        ]
    );
});

test("an expected unique missing live is a warning", () => {
    assert.deepEqual(pgUniques([{ columns: ["x"] }], []), [
        { code: "MISSING_UNIQUE", severity: "warning", table: "a" }
    ]);
});

test("copy plan contains only the column intersection", () => {
    const pg = table(
        "a",
        [
            column("id", "integer", { notNull: true }),
            column("name", "character varying", { maxLength: 8 }),
            column("pgOnly", "text")
        ],
        { primaryKey: ["id"] }
    );
    const { plans, findings } = planCopy(
        input({
            pgLive: catalog(pg, live("pgOnlyTable", "id")),
            sqliteLive: catalog(live("a", "id", "name", "sqliteOnly"))
        })
    );
    assert.deepEqual(plans, [
        {
            table: "a",
            columns: [
                { name: "id", kind: "text", notNull: true },
                { name: "name", kind: "text", notNull: false, maxLength: 8 }
            ],
            primaryKey: ["id"],
            uniques: [],
            foreignKeys: []
        }
    ]);
    assert.deepEqual(codes(findings), [
        {
            code: "SOURCE_ONLY_COLUMN",
            severity: "warning",
            table: "a",
            column: "sqliteOnly"
        }
    ]);
});

test("copy plan takes the indexes of the target that it can measure", () => {
    const columns = [
        column("id", "integer"),
        column("code", "text"),
        column("name", "text")
    ];
    const target: TableMeta = {
        ...table("a", columns),
        indexes: [["id"], ["code"], ["name", "id"], ["code"], ["pgOnly"], []]
    };
    const { plans } = planCopy({
        ...input({
            pgLive: catalog(target),
            sqliteLive: catalog(live("a", "id", "code", "name"))
        }),
        kinds: new Map<string, ColumnKind>([
            [columnKey("a", "id"), "int4"],
            [columnKey("a", "code"), "text"],
            [columnKey("a", "name"), "text"]
        ])
    });
    // once each, and only where a text column can make the row too long
    assert.deepEqual(plans[0].indexes, [["code"], ["name", "id"]]);
});

test("copy plan takes uniques from the drizzle catalog", () => {
    const where = `"a"."kind" = 'user'`;
    const expected = {
        ...drizzlePg("a", "id", "kind", "pgOnly"),
        uniques: [{ columns: ["id"], where }, { columns: ["pgOnly"] }]
    };
    const pg = {
        ...live("a", "id", "kind", "pgOnly"),
        uniques: [{ columns: ["id"], where: "((kind)::text = 'user'::text)" }]
    };
    const { plans } = planCopy(
        input({
            pgExpected: catalog(expected),
            pgLive: catalog(pg),
            sqliteLive: catalog(live("a", "id", "kind"))
        })
    );
    // the unique over a column that is not copied cannot be checked
    assert.deepEqual(plans[0].uniques, [{ columns: ["id"], where }]);
});

test("copy plan lists parents before children", () => {
    const child = {
        ...live("a", "parentId"),
        foreignKeys: [
            { columns: ["parentId"], refTable: "z", refColumns: ["id"] }
        ]
    };
    const { plans } = planCopy(
        input({
            pgLive: catalog(child, live("z", "id")),
            sqliteLive: catalog(live("a", "parentId"), live("z", "id"))
        })
    );
    assert.deepEqual(
        plans.map((plan) => plan.table),
        ["z", "a"]
    );
    assert.deepEqual(plans[1].foreignKeys, child.foreignKeys);
});

test("copy plan never contains versionMigrations", () => {
    const tables = () =>
        catalog(
            live("versionMigrations", "version"),
            live("__drizzle_migrations", "id"),
            live("a", "id")
        );
    const { plans, findings } = planCopy(
        input({ pgLive: tables(), sqliteLive: tables() })
    );
    assert.deepEqual(
        plans.map((plan) => plan.table),
        ["a"]
    );
    assert.deepEqual(findings, []);
});

const extraColumn = (rows: number, acceptLoss: string[] = []) =>
    planCopy(
        input({
            pgLive: catalog(live("a", "id")),
            sqliteLive: catalog(live("a", "id", "old")),
            rowCounts: new Map([["a", 5]]),
            nonNullCounts: new Map([
                [columnKey("a", "id"), 5],
                [columnKey("a", "old"), rows]
            ]),
            acceptLoss
        })
    ).findings;

test("extra source column without data is a warning", () => {
    assert.deepEqual(codes(extraColumn(0)), [
        {
            code: "SOURCE_ONLY_COLUMN",
            severity: "warning",
            table: "a",
            column: "old"
        }
    ]);
});

test("extra source column with data is DATA_LOSS", () => {
    const findings = extraColumn(3);
    assert.deepEqual(codes(findings), [
        { code: "DATA_LOSS", severity: "error", table: "a", column: "old" }
    ]);
    assert.equal(findings[0].count, 3);
});

test("accept-loss by table.column downgrades DATA_LOSS to a warning", () => {
    assert.deepEqual(codes(extraColumn(3, ["a.old"])), [
        { code: "DATA_LOSS", severity: "warning", table: "a", column: "old" }
    ]);
    assert.equal(extraColumn(3, ["a.other"])[0].severity, "error");
});

test("accept-loss by table does not accept the columns of a table", () => {
    assert.deepEqual(codes(extraColumn(3, ["a"])), [
        { code: "DATA_LOSS", severity: "error", table: "a", column: "old" },
        { code: "UNKNOWN_OPTION_NAME", severity: "error", table: "a" }
    ]);
});

test("an accept-loss name that matches nothing is an error", () => {
    const unknown = extraColumn(0, ["a.id", "nothing", "a.old"]);
    assert.deepEqual(codes(unknown), [
        {
            code: "SOURCE_ONLY_COLUMN",
            severity: "warning",
            table: "a",
            column: "old"
        },
        {
            code: "UNKNOWN_OPTION_NAME",
            severity: "error",
            table: "a",
            column: "id"
        },
        { code: "UNKNOWN_OPTION_NAME", severity: "error", table: "nothing" }
    ]);
    assert.match(unknown[1].message, /--accept-loss a\.id/);
});

test("a skip-table name that matches no source table is an error", () => {
    const { findings } = planCopy(
        input({
            pgLive: catalog(live("a", "id"), live("pgOnly", "id")),
            sqliteLive: catalog(
                live("a", "id"),
                live("versionMigrations", "version")
            ),
            skipTables: ["A", "pgOnly", "versionMigrations"]
        })
    );
    assert.deepEqual(
        codes(findings),
        ["A", "pgOnly", "versionMigrations"].map((table) => ({
            code: "UNKNOWN_OPTION_NAME",
            severity: "error",
            table
        }))
    );
    assert.match(findings[0].message, /--skip-table A/);
});

test("accept-loss by table covers a source-only table", () => {
    const run = (rows: number, acceptLoss: string[]) =>
        codes(
            planCopy(
                input({
                    pgLive: catalog(),
                    sqliteLive: catalog(live("legacy", "id")),
                    rowCounts: new Map([["legacy", rows]]),
                    acceptLoss
                })
            ).findings
        );
    assert.deepEqual(run(2, []), [
        { code: "DATA_LOSS", severity: "error", table: "legacy" }
    ]);
    assert.deepEqual(run(2, ["legacy"]), [
        { code: "DATA_LOSS", severity: "warning", table: "legacy" }
    ]);
    assert.deepEqual(run(0, []), [
        { code: "SOURCE_ONLY_TABLE", severity: "warning", table: "legacy" }
    ]);
});

test("a column and a table that read like each other keep their counts", () => {
    const { findings } = planCopy(
        input({
            pgLive: catalog(live("a", "id")),
            sqliteLive: catalog(live("a", "id", "x.y"), live("a.x", "y")),
            rowCounts: new Map([
                ["a", 1],
                ["a.x", 0]
            ]),
            nonNullCounts: new Map([
                [columnKey("a", "id"), 1],
                [columnKey("a", "x.y"), 1],
                [columnKey("a.x", "y"), 0]
            ])
        })
    );
    const loss = findings.filter(({ code }) => code === "DATA_LOSS");
    assert.deepEqual(
        loss.map(({ table, column, count }) => [table, column, count]),
        [["a", "x.y", 1]]
    );
});

test("a dot in a source table or column name is an error", () => {
    const { findings } = planCopy(
        input({
            pgLive: catalog(live("a", "id")),
            sqliteLive: catalog(live("a", "id", "x.y"), live("b.c", "d")),
            skipTables: ["b.c"]
        })
    );
    assert.deepEqual(
        codes(findings).filter(({ code }) => code === "DOTTED_NAME"),
        [
            {
                code: "DOTTED_NAME",
                severity: "error",
                table: "a",
                column: "x.y"
            },
            { code: "DOTTED_NAME", severity: "error", table: "b.c" }
        ]
    );
});

test("accept-loss of table.column does not accept a table of that name", () => {
    const { findings } = planCopy(
        input({
            pgLive: catalog(live("sites", "id")),
            sqliteLive: catalog(
                live("sites", "id"),
                live("sites.networkId", "v")
            ),
            rowCounts: new Map([
                ["sites", 0],
                ["sites.networkId", 2]
            ]),
            acceptLoss: ["sites.networkId"]
        })
    );
    assert.deepEqual(
        findings.map(({ code, severity }) => [code, severity]),
        [
            ["DATA_LOSS", "error"],
            ["DOTTED_NAME", "error"],
            ["UNKNOWN_OPTION_NAME", "error"]
        ]
    );
});

test("a required target column the source lacks is an error", () => {
    const pg = table("a", [
        column("id", "integer", { notNull: true }),
        column("required", "text", { notNull: true }),
        column("defaulted", "text", { notNull: true, hasDefault: true }),
        column("generated", "integer", { notNull: true, autoIncrement: true }),
        column("optional", "text")
    ]);
    const check = (skipTables: string[]) =>
        codes(
            checkRequiredColumns(
                catalog(pg, live("pgOnly", "id")),
                catalog(live("a", "id")),
                skipTables
            )
        );
    assert.deepEqual(check([]), [
        {
            code: "REQUIRED_COLUMN",
            severity: "error",
            table: "a",
            column: "required"
        }
    ]);
    assert.deepEqual(check(["a"]), []);
});

const skipParent = (references: number, skipTables: string[]) => {
    const child = {
        ...live("child", "parentId"),
        foreignKeys: [
            { columns: ["parentId"], refTable: "parent", refColumns: ["id"] }
        ]
    };
    return planCopy(
        input({
            pgLive: catalog(child, live("parent", "id")),
            sqliteLive: catalog(
                live("child", "parentId"),
                live("parent", "id")
            ),
            rowCounts: new Map([
                ["child", 4],
                ["parent", 4]
            ]),
            nonNullCounts: new Map([
                [columnKey("child", "parentId"), references]
            ]),
            skipTables
        })
    );
};

test("skipping a table referenced by non-null child rows is SKIPPED_PARENT", () => {
    const { plans, findings } = skipParent(2, ["parent"]);
    assert.deepEqual(codes(findings), [
        { code: "SKIPPED_LOG", severity: "warning", table: "parent" },
        {
            code: "SKIPPED_PARENT",
            severity: "error",
            table: "child",
            column: "parentId"
        }
    ]);
    assert.equal(findings[1].count, 2);
    assert.deepEqual(
        plans.map((plan) => plan.table),
        ["child"]
    );
});

test("skipping a parent without references or with its child is fine", () => {
    assert.deepEqual(codes(skipParent(0, ["parent"]).findings), [
        { code: "SKIPPED_LOG", severity: "warning", table: "parent" }
    ]);
    assert.deepEqual(
        skipParent(2, ["parent", "child"]).findings.map(({ code }) => code),
        ["SKIPPED_LOG", "SKIPPED_LOG"]
    );
});

test("a skipped composite parent is counted as an upper bound", () => {
    const child = {
        ...live("child", "a", "b"),
        foreignKeys: [
            { columns: ["a", "b"], refTable: "parent", refColumns: ["a", "b"] }
        ]
    };
    const { findings } = planCopy(
        input({
            pgLive: catalog(child, live("parent", "a", "b")),
            sqliteLive: catalog(
                live("child", "a", "b"),
                live("parent", "a", "b")
            ),
            nonNullCounts: new Map([
                [columnKey("child", "a"), 5],
                [columnKey("child", "b"), 3]
            ]),
            skipTables: ["parent"]
        })
    );
    assert.equal(findings[1].code, "SKIPPED_PARENT");
    assert.equal(findings[1].count, 3);
    assert.match(findings[1].message, /in up to 3 rows/);
    assert.doesNotMatch(skipParent(2, ["parent"]).findings[1].message, /up to/);
});

test("a missing count or column kind stops the plan", () => {
    const tables = {
        pgLive: catalog(live("a", "id")),
        sqliteLive: catalog(live("a", "id", "old"))
    };
    assert.throws(
        () => planCopy(input({ ...tables, nonNullCounts: new Map() })),
        /no count for \["a","old"\]/
    );
    assert.throws(
        () =>
            planCopy(
                input({
                    pgLive: catalog(),
                    sqliteLive: tables.sqliteLive,
                    rowCounts: new Map()
                })
            ),
        /no count for a/
    );
    assert.throws(
        () => planCopy(input({ ...tables, kinds: new Map() })),
        /no column kind for a\.id/
    );
});

// Answers every statement and pragma with the given rows.
function source(rows: unknown[] | Error): Database {
    const answer = () => {
        if (rows instanceof Error) {
            throw rows;
        }
        return rows;
    };
    return {
        pragma: answer,
        prepare: () => ({ all: answer })
    } as unknown as Database;
}

test("a source journal newer than the tool stops the run", () => {
    const check = (...versions: string[]) =>
        codes(
            checkSourceVersion(
                source(versions.map((version) => ({ version }))),
                "1.29.1"
            )
        );
    assert.deepEqual(check("1.9.0", "1.29.1"), []);
    assert.deepEqual(check("1.30.0", "1.2.0"), [
        {
            code: "SOURCE_NEWER",
            severity: "error",
            table: "versionMigrations"
        }
    ]);
});

test("a source journal older than the last known script stops the run", () => {
    const check = (...versions: string[]) =>
        codes(
            checkSourceVersion(
                source(versions.map((version) => ({ version }))),
                "1.29.1"
            )
        );
    const older = [
        {
            code: "SOURCE_OLDER",
            severity: "error",
            table: "versionMigrations"
        }
    ];
    assert.deepEqual(check("1.0.0", "1.28.2"), older);
    assert.deepEqual(check(), older);
    // a release candidate of the script version has run that script
    assert.deepEqual(check(`${LAST_SCRIPT_VERSION}-rc.1`), []);
    assert.deepEqual(check("1.0.0", LAST_SCRIPT_VERSION), []);
});

// the script list cannot be imported: importing it runs the migrations
test("the last known script is the newest one in the repository", () => {
    const versions = readdirSync(join(import.meta.dirname, "../scriptsSqlite"))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => semver.coerce(name.replace(/\.ts$/, ""))!.version)
        .sort(semver.rcompare);
    assert.equal(LAST_SCRIPT_VERSION, versions[0]);
});

test("ERROR_CODES holds the codes of the whole tool once", () => {
    assert.deepEqual(
        [...ERROR_CODES].sort(),
        [
            "BAD_BOOLEAN",
            "BAD_INT4",
            "BAD_INT8",
            "BAD_REAL",
            "BAD_TEXT",
            "DATA_LOSS",
            "DOTTED_NAME",
            "DUPLICATE_KEY",
            "INVALID_UTF8",
            "EXTRA_COLUMN",
            "EXTRA_TABLE",
            "MISSING_COLUMN",
            "MISSING_TABLE",
            "NOT_NULL_MISMATCH",
            "NULL_IN_NOT_NULL",
            "NUL_CHARACTER",
            "ORPHAN",
            "PRIMARY_KEY_MISMATCH",
            "REQUIRED_COLUMN",
            "SKIPPED_PARENT",
            "SOURCE_FOREIGN_KEY",
            "SOURCE_HOT_JOURNAL",
            "SOURCE_NEWER",
            "SOURCE_OLDER",
            "SEQUENCE_OUT_OF_RANGE",
            "SOURCE_ENCODING",
            "SOURCE_INTEGRITY",
            "SOURCE_WAL",
            "SOURCE_WITHOUT_ROWID",
            "TARGET_NOT_EMPTY",
            "TARGET_NO_JOURNAL",
            "TARGET_VERSION",
            "SERVER_LOG_VALUES",
            "TOO_LONG",
            "TRUNCATE_BLOCKED",
            "TYPE_MISMATCH",
            "UNEXPECTED_UNIQUE",
            "UNKNOWN_OPTION_NAME"
        ].sort()
    );
});

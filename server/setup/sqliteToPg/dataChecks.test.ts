import { test } from "node:test";
import assert from "node:assert/strict";
import type { Database } from "better-sqlite3";
import {
    buildDataChecks,
    defineFunctions,
    rowidLists,
    runDataChecks,
    tableChecks,
    type DataCheck
} from "./dataChecks";
import type { TableCopyPlan } from "./preflight";
import type { ColumnKind } from "./types";

type Column = TableCopyPlan["columns"][number];

function column(
    name: string,
    kind: ColumnKind,
    extra: Partial<Column> = {}
): Column {
    return { name, kind, notNull: false, ...extra };
}

function plan(
    table: string,
    columns: Column[],
    extra: Partial<TableCopyPlan> = {}
): TableCopyPlan {
    return {
        table,
        columns,
        primaryKey: [],
        uniques: [],
        foreignKeys: [],
        ...extra
    };
}

// the one check of a code
function pick(checks: DataCheck[], code: string): DataCheck {
    const found = checks.filter((check) => check.code === code);
    assert.equal(found.length, 1, code);
    return found[0];
}

// the SQL of that check for a table with this one column
function sqlFor(code: string, entry: Column): string {
    return pick(buildDataChecks([plan("t", [entry])]), code).sql;
}

test("every value check counts the rows of its table and names the column", () => {
    const entry = column("c", "bool", { notNull: true, maxLength: 1 });
    const values = buildDataChecks([plan("t", [entry])]).filter(
        (check) => check.code !== "SOURCE_FOREIGN_KEY"
    );
    assert.deepEqual(
        values.map(({ code, table, column }) => [code, table, column]),
        [
            ["BAD_BOOLEAN", "t", "c"],
            ["TOO_LONG", "t", "c"],
            ["NULL_IN_NOT_NULL", "t", "c"]
        ]
    );
    for (const { sql } of values) {
        assert.match(sql, /^SELECT count\(\*\) AS n FROM "t" WHERE /);
    }
});

test("BAD_BOOLEAN accepts only the integers 0 and 1", () => {
    const sql = sqlFor("BAD_BOOLEAN", column("c", "bool"));
    assert.ok(sql.includes(`typeof("t"."c") NOT IN ('null', 'integer')`), sql);
    assert.ok(sql.includes(`"t"."c" NOT IN (0, 1)`), sql);
});

test("BAD_INT4 checks the storage class and both bounds", () => {
    const sql = sqlFor("BAD_INT4", column("c", "int4"));
    assert.ok(sql.includes(`typeof("t"."c") NOT IN ('null', 'integer')`), sql);
    assert.ok(
        sql.includes(`"t"."c" NOT BETWEEN -2147483648 AND 2147483647`),
        sql
    );
});

test("BAD_INT8 checks the storage class", () => {
    const sql = sqlFor("BAD_INT8", column("c", "int8"));
    assert.ok(sql.includes(`typeof("t"."c") NOT IN ('null', 'integer')`), sql);
});

test("BAD_REAL accepts integers and reals", () => {
    const sql = sqlFor("BAD_REAL", column("c", "real"));
    assert.ok(
        sql.includes(`typeof("t"."c") NOT IN ('null', 'integer', 'real')`),
        sql
    );
});

test("BAD_REAL covers overflow and underflow of a PostgreSQL real", () => {
    const sql = sqlFor("BAD_REAL", column("c", "real"));
    assert.ok(sql.includes(`"t"."c" >= 3.402823567797335e+38`), sql);
    assert.ok(sql.includes(`"t"."c" <= -3.402823567797335e+38`), sql);
    // zero is fine, anything else that close to it rounds to zero
    assert.ok(
        sql.includes(
            `("t"."c" <> 0 AND "t"."c" > -7.006492321624085e-46 AND "t"."c" < 7.006492321624085e-46)`
        ),
        sql
    );
    // abs() would fail on the smallest integer
    assert.doesNotMatch(sql, /abs\(/);
});

test("BAD_TEXT looks for blobs", () => {
    const sql = sqlFor("BAD_TEXT", column("c", "text"));
    assert.ok(sql.includes(`typeof("t"."c") = 'blob'`), sql);
});

test("NUL_CHARACTER looks for a zero byte in text", () => {
    const sql = sqlFor("NUL_CHARACTER", column("c", "text"));
    assert.ok(sql.includes(`instr("t"."c", char(0)) > 0`), sql);
});

test("TOO_LONG compares with the maximum length", () => {
    const sql = sqlFor("TOO_LONG", column("c", "text", { maxLength: 17 }));
    assert.ok(sql.includes(`length("t"."c") > 17`), sql);
    const unbounded = buildDataChecks([plan("t", [column("c", "text")])]);
    assert.ok(!unbounded.some((check) => check.code === "TOO_LONG"));
});

test("NULL_IN_NOT_NULL covers only NOT NULL columns", () => {
    const sql = sqlFor(
        "NULL_IN_NOT_NULL",
        column("c", "text", { notNull: true })
    );
    assert.ok(sql.includes(`"t"."c" IS NULL`), sql);
    const nullable = buildDataChecks([plan("t", [column("c", "text")])]);
    assert.ok(!nullable.some((check) => check.code === "NULL_IN_NOT_NULL"));
});

test("no boolean check for text columns", () => {
    const codes = buildDataChecks([plan("t", [column("c", "text")])]).map(
        (check) => check.code
    );
    assert.deepEqual(codes, [
        "BAD_TEXT",
        "NUL_CHARACTER",
        "INVALID_UTF8",
        "SOURCE_FOREIGN_KEY"
    ]);
});

const mixed = plan("t", [
    column("a", "text"),
    column("n", "int4"),
    column("b", "text")
]);

// one call per row: the separator is ASCII, so no two values can complete each
// other's bytes
test("values too long for an index row of the target are a warning", () => {
    const indexed = plan("t", [column("a", "text"), column("b", "int4")], {
        indexes: [["a", "b"]]
    });
    const checks = buildDataChecks([indexed]).filter(
        ({ code }) => code === "INDEX_ROW_TOO_LONG"
    );
    assert.equal(
        checks[0].scan!.condition,
        `coalesce(octet_length("t"."a"), 0) + coalesce(octet_length("t"."b"), 0) > 2700`
    );
    const findings = runDataChecks(
        database((sql) =>
            sql.includes("pragma_foreign_key_check")
                ? { n: 0, other: 0 }
                : Object.fromEntries(
                      Array.from(sql.matchAll(/ AS (n\d+)/g), ([, name]) => [
                          name,
                          sql
                              .split(` AS ${name}`)[0]
                              .split("count(*) FILTER")
                              .at(-1)!
                              .includes("octet_length")
                              ? 3
                              : 0
                      ])
                  )
        ),
        buildDataChecks([indexed])
    );
    assert.deepEqual(findings, [
        {
            code: "INDEX_ROW_TOO_LONG",
            severity: "warning",
            table: "t",
            column: "a, b",
            count: 3,
            message:
                "t.a, b: 3 rows may be too long for an index of the target (about 2700 bytes): the copy would end with 54000"
        }
    ]);
});

test("INVALID_UTF8 hands the text values of a row to one call", () => {
    const checks = buildDataChecks([mixed]).filter(
        ({ code }) => code === "INVALID_UTF8"
    );
    assert.equal(checks.length, 1);
    assert.equal(
        checks[0].scan!.condition,
        `NOT copy_is_utf8(CAST(concat_ws(' ', ` +
            `CASE WHEN typeof("t"."a") = 'text' THEN "t"."a" END, ` +
            `CASE WHEN typeof("t"."b") = 'text' THEN "t"."b" END) AS BLOB))`
    );
});

test("the UTF-8 function judges the bytes", () => {
    const defined: Record<string, (bytes: Buffer) => number> = {};
    defineFunctions({
        function: (
            name: string,
            _options: unknown,
            body: (bytes: Buffer) => number
        ) => {
            defined[name] = body;
        }
    } as unknown as Database);
    const judge = defined.copy_is_utf8;
    assert.equal(judge(Buffer.from("plain Ünïcode \u{1F600} \uFFFD")), 1);
    assert.equal(judge(Buffer.alloc(0)), 1);
    // a lone continuation byte, a cut sequence, an overlong form, a surrogate
    for (const bytes of [
        [0x61, 0x80],
        [0xc3],
        [0xc0, 0xaf],
        [0xed, 0xa0, 0x80]
    ]) {
        assert.equal(judge(Buffer.from(bytes)), 0);
    }
});

test("rows that are not UTF-8 are counted per column, without a value", () => {
    const statements: string[] = [];
    const findings = runDataChecks(
        database((sql) => {
            statements.push(sql);
            if (sql.includes("pragma_foreign_key_check")) {
                return { n: 0, other: 0 };
            }
            // the shared scan finds two rows, the second statement says where
            return sql.includes(`"t"."n"`)
                ? { n0: 0, n1: 0, n2: 0, n3: 0, n4: 0, n5: 2 }
                : { n0: 0, n1: 2 };
        }),
        buildDataChecks([mixed])
    );
    assert.equal(statements.length, 3);
    assert.deepEqual(
        findings.map(({ message }) => message),
        ["t.b: text that is not UTF-8 in 2 rows (--drop-rows t:INVALID_UTF8)"]
    );
});

test("a clean table takes no second look for UTF-8", () => {
    const statements: string[] = [];
    runDataChecks(
        database((sql) => {
            statements.push(sql);
            return { n: 0, other: 0 };
        }),
        buildDataChecks([mixed])
    );
    assert.equal(statements.length, 2);
});

test("DUPLICATE_KEY groups the primary key and every unique", () => {
    const checks = buildDataChecks([
        plan("t", [column("a", "text"), column("b", "int4")], {
            primaryKey: ["a"],
            uniques: [{ columns: ["a", "b"] }]
        })
    ]).filter((check) => check.code === "DUPLICATE_KEY");
    assert.deepEqual(
        checks.map((check) => check.column),
        ["a", "a, b"]
    );
    const { sql } = checks[1];
    for (const part of [
        `"t"."a" IS NOT NULL AND "t"."b" IS NOT NULL`,
        `GROUP BY "t"."a" COLLATE BINARY, "t"."b" COLLATE`,
        "HAVING count(*) > 1",
        `sum("size" - 1)`
    ]) {
        assert.ok(sql.includes(part), part);
    }
});

test("no duplicate or orphan check without a key", () => {
    const codes = buildDataChecks([plan("t", [column("a", "int8")])]).map(
        (check) => check.code
    );
    assert.deepEqual(codes, ["BAD_INT8", "SOURCE_FOREIGN_KEY"]);
});

test("partial unique check restricts rows to the predicate", () => {
    const where = `"virtualApiKeys"."kind" = 'user'`;
    const { sql } = pick(
        buildDataChecks([
            plan(
                "virtualApiKeys",
                [column("userId", "text"), column("kind", "text")],
                { uniques: [{ columns: ["userId"], where }] }
            )
        ]),
        "DUPLICATE_KEY"
    );
    assert.ok(sql.includes(`AND (${where}) GROUP BY`), sql);
});

const family = [
    plan(
        "parent",
        [column("a", "int4"), column("b", "text")],
        // no key of its own, so only the child is checked
        {}
    ),
    plan("child", [column("x", "int4"), column("y", "text")], {
        foreignKeys: [
            {
                columns: ["x", "y"],
                refTable: "parent",
                refColumns: ["a", "b"]
            }
        ]
    })
];

test("composite foreign key joins on all columns", () => {
    const orphans = buildDataChecks(family).filter(
        ({ code }) => code === "ORPHAN"
    );
    assert.equal(orphans.length, 1);
    const [check] = orphans;
    assert.equal(check.table, "child");
    assert.equal(check.column, "x, y");
    for (const part of [
        `"child"."x" IS NOT NULL AND "child"."y" IS NOT NULL`,
        `NOT EXISTS (SELECT 1 FROM "parent" AS "_parent"`,
        `"_parent"."a" = "child"."x" COLLATE BINARY`,
        // text compares as text, the way the converted value will
        `"_parent"."b" = CAST("child"."y" AS TEXT) COLLATE BINARY`
    ]) {
        assert.ok(check.sql.includes(part), part);
    }
});

test("no orphan check for a parent that is not copied", () => {
    const checks = buildDataChecks([family[1]]);
    assert.ok(!checks.some((check) => check.code === "ORPHAN"));
});

test("SOURCE_FOREIGN_KEY separates copied columns from the others", () => {
    const { sql } = pick(
        buildDataChecks([plan("t", [column("x", "int4")])]),
        "SOURCE_FOREIGN_KEY"
    );
    for (const part of [
        "pragma_foreign_key_check('t')",
        "pragma_foreign_key_list('t')",
        `NOT IN ('x')`,
        "AS n",
        "AS other"
    ]) {
        assert.ok(sql.includes(part), part);
    }
});

test("quotes identifiers containing a double quote", () => {
    const checks = buildDataChecks([
        plan(`we"ird's`, [column(`co"l`, "bool")], { primaryKey: [`co"l`] })
    ]);
    for (const [code, part] of [
        ["BAD_BOOLEAN", `FROM "we""ird's" WHERE`],
        ["BAD_BOOLEAN", `"we""ird's"."co""l"`],
        ["DUPLICATE_KEY", `GROUP BY "we""ird's"."co""l"`],
        ["SOURCE_FOREIGN_KEY", `pragma_foreign_key_check('we"ird''s')`]
    ]) {
        assert.ok(pick(checks, code).sql.includes(part), part);
    }
});

function database(answer: (sql: string) => Record<string, unknown>): Database {
    return {
        prepare: (sql: string) => ({ get: () => answer(sql) })
    } as unknown as Database;
}

test("excluded rowids are bound, never written into a statement", () => {
    const lists = rowidLists(
        new Map([
            ["parent", new Set([111111n])],
            ["child", new Set([222222n])]
        ])
    );
    const checks = [
        ...tableChecks(family[0], family, lists),
        ...tableChecks(family[1], family, lists)
    ];
    for (const check of checks) {
        assert.doesNotMatch(check.sql, /111111|222222/);
        assert.doesNotMatch(check.scan?.condition ?? "", /111111|222222/);
        assert.doesNotMatch(check.scan?.kept ?? "", /111111|222222/);
    }
    const orphan = pick(checks, "ORPHAN");
    for (const part of [
        `"child"._rowid_ NOT IN (SELECT value FROM json_each(@own))`,
        `"_parent"._rowid_ NOT IN (SELECT value FROM json_each(@parent_0))`
    ]) {
        assert.ok(orphan.sql.includes(part), part);
    }
    assert.deepEqual(orphan.params, { own: "[222222]", parent_0: "[111111]" });
});

test("a shared scan and a single statement get their parameters", () => {
    const lists = rowidLists(new Map([["t", new Set([7n])]]));
    const plans = [plan("t", [column("a", "bool")], { primaryKey: ["a"] })];
    const bound: unknown[][] = [];
    const db = {
        prepare: () => ({
            get: (...args: unknown[]) => {
                bound.push(args);
                return { n: 0, n0: 0, other: 0 };
            }
        })
    } as unknown as Database;
    runDataChecks(db, tableChecks(plans[0], plans, lists));
    assert.deepEqual(bound, [
        [{ own: "[7]" }],
        [{ own: "[7]" }],
        [{ own: "[7]" }]
    ]);
});

test("row checks of one table share a single scan", () => {
    const statements: string[] = [];
    const checks = buildDataChecks([
        plan("t", [
            column("a", "bool", { notNull: true }),
            column("b", "int4")
        ]),
        plan("u", [column("c", "text")])
    ]);
    const findings = runDataChecks(
        database((sql) => {
            statements.push(sql);
            if (sql.includes("pragma_foreign_key_check")) {
                return { n: 0, other: 0 };
            }
            return sql.endsWith('FROM "t"')
                ? { n0: 0, n1: 2, n2: 5 }
                : { n0: 0, n1: 0 };
        }),
        checks
    );
    assert.equal(statements.filter((sql) => sql.includes("FILTER")).length, 2);
    assert.equal(statements.length, 4);
    assert.deepEqual(
        findings.map(({ code, table, column, count, severity }) => [
            code,
            table,
            column,
            count,
            severity
        ]),
        [
            ["NULL_IN_NOT_NULL", "t", "a", 2, "error"],
            ["BAD_INT4", "t", "b", 5, "error"]
        ]
    );
});

test("a finding names table, column, count and rule, never a value", () => {
    const [found] = runDataChecks(
        database(() => ({ n: 3, secret: "SECRET" })),
        [{ code: "DUPLICATE_KEY", table: "t", column: "a", sql: "SELECT 1" }]
    );
    assert.equal(
        found.message,
        "t.a: 3 rows repeat a key (--drop-rows t:DUPLICATE_KEY)"
    );
    assert.doesNotMatch(JSON.stringify(found), /SECRET/);
});

test("violations on columns that are not copied are a warning", () => {
    const findings = runDataChecks(
        database(() => ({ n: 0, other: 4 })),
        [{ code: "SOURCE_FOREIGN_KEY", table: "t", sql: "SELECT 1" }]
    );
    assert.deepEqual(
        findings.map(({ severity, count }) => [severity, count]),
        [["warning", 4]]
    );
});

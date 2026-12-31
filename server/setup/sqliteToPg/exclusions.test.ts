import { test } from "node:test";
import assert from "node:assert/strict";
import type { Database } from "better-sqlite3";
import { parseDropRule, resolveExclusions } from "./exclusions";
import type { TableCopyPlan } from "./preflight";

type FakeRow = {
    // fails the check of the boolean column
    bad?: boolean;
    // fails the check of the integer column
    badSize?: boolean;
    // id of the row it references in the parent table
    parent?: number;
    // rows with the same value in this key repeat it
    keys?: string[];
    // reported by PRAGMA foreign_key_check
    violates?: boolean;
};
type World = Record<string, { parent?: string; rows: Record<number, FakeRow> }>;

function ids(list: string | undefined): Set<number> {
    return new Set(list ? (JSON.parse(list) as number[]) : []);
}

type Params = Record<string, string>;

// Reads the excluded rows of a statement and its parameters, as SQLite would.
function excludedRows(sql: string, params: Params, rowid: string): Set<number> {
    const start = `${rowid} NOT IN (SELECT value FROM json_each(@`;
    const at = sql.indexOf(start);
    if (at < 0) {
        return new Set();
    }
    const name = sql.slice(at + start.length).match(/^\w+/)![0];
    if (!params[name]) {
        throw new Error(`no value for @${name}`);
    }
    return ids(params[name]);
}

function database(world: World): Database {
    function answer(sql: string, params: Params): Record<string, unknown>[] {
        const violation = sql.match(/pragma_foreign_key_check\('(\w+)'\)/);
        // the table of the statement, not the parent of an orphan subquery
        const name =
            violation?.[1] ?? sql.match(/FROM "(\w+)"(?! AS "_parent")/)![1];
        const { parent, rows } = world[name];
        const own = excludedRows(
            sql,
            params,
            violation ? `"_violation".rowid` : `"${name}"._rowid_`
        );
        const left = Object.entries(rows)
            .map(([id, row]) => ({ id: Number(id), ...row }))
            .filter((row) => !own.has(row.id));
        const orphan = (row: FakeRow) => {
            const gone = excludedRows(sql, params, `"_parent"._rowid_`);
            return (
                row.parent !== undefined &&
                (!world[parent!].rows[row.parent] || gone.has(row.parent))
            );
        };
        const matches = (condition: string, row: FakeRow) =>
            (condition.includes("NOT EXISTS") && orphan(row)) ||
            (condition.includes("NOT IN (0, 1)") && row.bad === true) ||
            (condition.includes("NOT BETWEEN") && row.badSize === true);

        if (violation) {
            const found = left.filter((row) => row.violates);
            return sql.startsWith("SELECT count")
                ? [{ n: found.length, other: 0 }]
                : found.map(({ id }) => ({ id: String(id) }));
        }
        if (sql.includes("HAVING")) {
            const key = Number(sql.match(/GROUP BY "\w+"\."k(\d)"/)![1]);
            const groups = new Map<string, number[]>();
            for (const row of left) {
                const value = row.keys?.[key];
                if (value !== undefined) {
                    groups.set(value, [...(groups.get(value) ?? []), row.id]);
                }
            }
            const repeated = [...groups.values()].filter(
                (group) => group.length > 1
            );
            return sql.startsWith("SELECT group_concat")
                ? repeated.map((group) => ({
                      ids: [...group].reverse().join()
                  }))
                : [
                      {
                          n: repeated.reduce(
                              (n, group) => n + group.length - 1,
                              0
                          )
                      }
                  ];
        }
        if (sql.includes("FILTER")) {
            const result: Record<string, number> = {};
            for (const part of sql.split("count(*) FILTER (WHERE ").slice(1)) {
                const end = part.search(/\) AS n\d/);
                const column = part.slice(end).match(/n\d+/)![0];
                result[column] = left.filter((row) =>
                    matches(part.slice(0, end), row)
                ).length;
            }
            return [result];
        }
        return left
            .filter((row) => matches(sql, row))
            .map(({ id }) => ({ id: String(id) }));
    }
    return {
        prepare: (sql: string) => ({
            all: (params: Params = {}) => answer(sql, params),
            get: (params: Params = {}) => answer(sql, params)[0]
        })
    } as unknown as Database;
}

function plan(
    table: string,
    extra: {
        parent?: string;
        flag?: boolean;
        size?: boolean;
        keys?: number;
    } = {}
): TableCopyPlan {
    const keys = Array.from({ length: extra.keys ?? 0 }, (_, i) => `k${i}`);
    return {
        table,
        columns: [
            ...(extra.flag
                ? [{ name: "flag", kind: "bool" as const, notNull: false }]
                : []),
            ...(extra.size
                ? [{ name: "size", kind: "int4" as const, notNull: false }]
                : []),
            ...(extra.parent
                ? [{ name: "parentId", kind: "int4" as const, notNull: false }]
                : []),
            ...keys.map((name) => ({
                name,
                kind: "text" as const,
                notNull: false
            }))
        ],
        primaryKey: [],
        uniques: keys.map((name) => ({ columns: [name] })),
        foreignKeys: extra.parent
            ? [
                  {
                      columns: ["parentId"],
                      refTable: extra.parent,
                      refColumns: ["id"]
                  }
              ]
            : []
    };
}

const plans = [
    plan("orgs", { flag: true }),
    plan("sites", { parent: "orgs" }),
    plan("targets", { parent: "sites" })
];

// org 1 is broken and has site 10, which has target 100
function family(): World {
    return {
        orgs: { rows: { 1: { bad: true }, 2: {} } },
        sites: {
            parent: "orgs",
            rows: { 10: { parent: 1 }, 20: { parent: 2 } }
        },
        targets: {
            parent: "sites",
            rows: { 100: { parent: 10 }, 200: { parent: 20 } }
        }
    };
}

const rules = (...values: string[]) => values.map(parseDropRule);

function excluded(result: ReturnType<typeof resolveExclusions>) {
    return Object.fromEntries(
        [...result.excluded].map(([table, rows]) => [table, [...rows]])
    );
}

function summary({ findings }: ReturnType<typeof resolveExclusions>) {
    return findings.map(({ code, table, severity, count }) =>
        [severity, table, code, count].join(" ")
    );
}

test("without a rule every data finding stays an error", () => {
    const world = family();
    world.sites.rows[30] = { parent: 9 };
    const result = resolveExclusions(database(world), plans, []);
    assert.deepEqual(summary(result), [
        "error orgs BAD_BOOLEAN 1",
        "error sites ORPHAN 1"
    ]);
    assert.equal(result.excluded.size, 0);
    assert.deepEqual(result.dropped, []);
});

test("a rule excludes exactly the rows of its code", () => {
    const world = family();
    world.orgs.rows[3] = { bad: true };
    const result = resolveExclusions(
        database(world),
        [plans[0]],
        rules("orgs:BAD_BOOLEAN")
    );
    assert.deepEqual(excluded(result), { orgs: [1n, 3n] });
    assert.deepEqual(result.dropped, [
        { table: "orgs", code: "BAD_BOOLEAN", rows: 2 }
    ]);
    assert.deepEqual(result.findings, []);
});

test("an ORPHAN rule leaves a row with a bad value", () => {
    const world: World = {
        orgs: { rows: { 2: {} } },
        sites: {
            parent: "orgs",
            rows: { 10: { parent: 9 }, 20: { parent: 2, bad: true } }
        }
    };
    const result = resolveExclusions(
        database(world),
        [plan("orgs"), plan("sites", { parent: "orgs", flag: true })],
        rules("sites:ORPHAN")
    );
    assert.deepEqual(excluded(result), { sites: [10n] });
    assert.deepEqual(summary(result), ["error sites BAD_BOOLEAN 1"]);
});

test("a rule for one value code leaves the rows of another", () => {
    const world: World = {
        t: { rows: { 1: { bad: true }, 2: { badSize: true }, 3: {} } }
    };
    const result = resolveExclusions(
        database(world),
        [plan("t", { flag: true, size: true })],
        rules("t:BAD_BOOLEAN")
    );
    assert.deepEqual(excluded(result), { t: [1n] });
    assert.deepEqual(summary(result), ["error t BAD_INT4 1"]);
});

test("dropping a parent reports its children as ORPHAN", () => {
    const result = resolveExclusions(
        database(family()),
        plans,
        rules("orgs:BAD_BOOLEAN")
    );
    assert.deepEqual(summary(result), ["error sites ORPHAN 1"]);
});

test("children are not dropped without their own rule", () => {
    const result = resolveExclusions(
        database(family()),
        plans,
        rules("orgs:BAD_BOOLEAN")
    );
    assert.deepEqual(excluded(result), { orgs: [1n] });
    assert.deepEqual(result.dropped, [
        { table: "orgs", code: "BAD_BOOLEAN", rows: 1 }
    ]);
});

test("rules resolve across two levels", () => {
    const first = resolveExclusions(
        database(family()),
        plans,
        rules("orgs:BAD_BOOLEAN", "sites:ORPHAN")
    );
    assert.deepEqual(summary(first), ["error targets ORPHAN 1"]);
    // the order of the rules does not matter
    const second = resolveExclusions(
        database(family()),
        plans,
        rules("targets:ORPHAN", "sites:ORPHAN", "orgs:BAD_BOOLEAN")
    );
    assert.deepEqual(excluded(second), {
        orgs: [1n],
        sites: [10n],
        targets: [100n]
    });
    assert.deepEqual(second.findings, []);
});

test("duplicate keeps the lowest rowid", () => {
    const world: World = {
        t: {
            rows: {
                3: { keys: ["a"] },
                5: { keys: ["a"] },
                7: { keys: ["a"] },
                9: { keys: ["b"] }
            }
        }
    };
    const result = resolveExclusions(
        database(world),
        [plan("t", { keys: 1 })],
        rules("t:DUPLICATE_KEY")
    );
    assert.deepEqual(excluded(result), { t: [5n, 7n] });
    assert.deepEqual(result.findings, []);
});

test("a row dropped for one key no longer counts for another", () => {
    // 2 repeats the second key of 1 and goes, so 3 repeats nothing that stays
    const world: World = {
        t: {
            rows: {
                1: { keys: ["a", "p"] },
                2: { keys: ["b", "p"] },
                3: { keys: ["b", "r"] }
            }
        }
    };
    const result = resolveExclusions(
        database(world),
        [plan("t", { keys: 2 })],
        rules("t:DUPLICATE_KEY")
    );
    assert.deepEqual(excluded(result), { t: [2n] });
    assert.deepEqual(result.findings, []);
});

test("an orphan does not take the good duplicate with it", () => {
    const world: World = {
        orgs: { rows: { 2: {} } },
        sites: {
            parent: "orgs",
            rows: {
                10: { parent: 1, keys: ["a"] },
                20: { parent: 2, keys: ["a"] }
            }
        }
    };
    const sites = plan("sites", { parent: "orgs", keys: 1 });
    const result = resolveExclusions(
        database(world),
        [plan("orgs"), sites],
        rules("sites:DUPLICATE_KEY", "sites:ORPHAN")
    );
    assert.deepEqual(excluded(result), { sites: [10n] });
});

test("a source violation on dropped rows needs no second rule", () => {
    const world = family();
    world.sites.rows[30] = { parent: 9, violates: true };
    const result = resolveExclusions(
        database(world),
        plans,
        rules("sites:ORPHAN")
    );
    assert.deepEqual(summary(result), ["error orgs BAD_BOOLEAN 1"]);
});

test("rule for a non data code is rejected", () => {
    for (const value of [
        "sites:DATA_LOSS",
        "sites:MISSING_TABLE",
        "sites:NOPE",
        "sites",
        ":ORPHAN"
    ]) {
        assert.throws(() => parseDropRule(value), /--drop-rows/, value);
    }
    assert.deepEqual(parseDropRule("sites:ORPHAN"), {
        table: "sites",
        code: "ORPHAN"
    });
});

test("unmatched rule is a warning", () => {
    const result = resolveExclusions(
        database(family()),
        plans,
        rules("orgs:BAD_BOOLEAN", "sites:ORPHAN", "orgs:ORPHAN")
    );
    assert.deepEqual(summary(result), [
        "error targets ORPHAN 1",
        "warning orgs UNUSED_DROP_RULE "
    ]);
});

test("a rule whose rows are already excluded says so", () => {
    const world = family();
    world.sites.rows[30] = { parent: 9, violates: true };
    const result = resolveExclusions(
        database(world),
        plans,
        rules("sites:ORPHAN", "sites:SOURCE_FOREIGN_KEY")
    );
    assert.equal(
        result.findings.at(-1)!.message,
        "--drop-rows sites:SOURCE_FOREIGN_KEY excluded no further row"
    );
});

test("a rule given twice counts once", () => {
    const result = resolveExclusions(
        database(family()),
        plans,
        rules("orgs:ORPHAN", "orgs:ORPHAN", "nope:ORPHAN", "nope:ORPHAN")
    );
    const codes = result.findings.map(({ code }) => code);
    assert.equal(codes.filter((c) => c === "UNUSED_DROP_RULE").length, 1);
    assert.equal(codes.filter((c) => c === "UNKNOWN_OPTION_NAME").length, 1);
});

test("a rule for a table that is not copied is an error", () => {
    const result = resolveExclusions(
        database(family()),
        plans,
        rules("nope:ORPHAN")
    );
    assert.ok(
        summary(result).includes("error nope UNKNOWN_OPTION_NAME "),
        summary(result).join()
    );
    assert.equal(result.excluded.size, 0);
});

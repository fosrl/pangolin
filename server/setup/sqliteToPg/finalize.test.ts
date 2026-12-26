import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import type { Client } from "pg";
import {
    analyzeTarget,
    checkHighWaterMarks,
    resetSequences,
    sequenceValue,
    truncateTarget
} from "./finalize";
import type { TableCopyPlan } from "./preflight";
import type { TableMeta } from "./types";

function plan(
    table: string,
    columns: string[],
    primaryKey: string[] = [columns[0]]
): TableCopyPlan {
    return {
        table,
        columns: columns.map((name) => ({
            name,
            kind: "int4",
            notNull: false
        })),
        primaryKey,
        uniques: [],
        foreignKeys: []
    };
}

type Call = { sql: string; values: unknown[] };

type Fake = {
    // "table.column" of every column that has a sequence, with its maximum
    sequences?: Record<string, string | null>;
    // tables in the target that are not part of the plan
    existing?: string[];
    // tables outside the plan that CASCADE would reach, and if they hold rows
    reached?: Record<string, boolean>;
    fail?: (sql: string) => unknown;
};

function target({
    sequences = {},
    existing = [],
    reached = {},
    fail
}: Fake = {}) {
    const calls: Call[] = [];
    const client = {
        query: async (sql: string, values: unknown[] = []) => {
            calls.push({ sql, values });
            const error = fail?.(sql);
            if (error) {
                throw error;
            }
            if (sql.includes("to_regclass($1) IS NOT NULL")) {
                const name = String(values[0]).replaceAll('"', "");
                return { rows: [{ found: existing.includes(name) }] };
            }
            if (sql.includes("pg_attribute")) {
                const name = String(values[0]).replaceAll('"', "");
                const rows = Object.keys(sequences)
                    .filter((key) => key.startsWith(`${name}.`))
                    .map((key) => ({
                        column: key.slice(name.length + 1),
                        sequence: `public.${key}`
                    }));
                return { rows };
            }
            if (sql.includes("pg_get_serial_sequence")) {
                const [table, column] = values as string[];
                const key = `${table.replaceAll('"', "")}.${column}`;
                return {
                    rows: [{ name: key in sequences ? `public.${key}` : null }]
                };
            }
            if (sql.includes("max(")) {
                const match = /max\("(.+)"\).* FROM "(.+)"/.exec(sql)!;
                return {
                    rows: [{ max: sequences[`${match[2]}.${match[1]}`] }]
                };
            }
            if (sql.includes("pg_constraint")) {
                return {
                    rows: Object.keys(reached).map((name) => ({ name }))
                };
            }
            if (sql.includes("EXISTS")) {
                const name = Object.keys(reached).find((table) =>
                    sql.includes(table)
                )!;
                return { rows: [{ found: reached[name] }] };
            }
            return { rows: [] };
        }
    } as unknown as Client;
    const matching = (part: string) =>
        calls.filter(({ sql }) => sql.includes(part));
    // sequence name and value of every setval
    const set = () => matching("setval(").map(({ values }) => values);
    return { client, calls, matching, set };
}

test("takes the sqlite high water mark over the column maximum", () => {
    assert.equal(sequenceValue(5n, 9n), 9n);
    assert.equal(sequenceValue(9n, 5n), 9n);
});

test("takes the column maximum without a sqlite entry", () => {
    assert.equal(sequenceValue(5n, undefined), 5n);
});

test("keeps the mark of an emptied table", () => {
    assert.equal(sequenceValue(null, 9n), 9n);
});

test("leaves an unused sequence alone", () => {
    assert.equal(sequenceValue(null, undefined), null);
});

// the smallest value of a sequence is 1, setval would fail
test("leaves the sequence alone when no value is positive", () => {
    assert.equal(sequenceValue(0n, undefined), null);
    assert.equal(sequenceValue(-5n, 0n), null);
    assert.equal(sequenceValue(-5n, 9n), 9n);
});

test("resetSequences calls setval for every column with a serial sequence", async () => {
    const { client, matching, set } = target({
        sequences: { "a.id": "4", "a.other": "7", "b.id": "2" }
    });
    const count = await resetSequences(
        client,
        [plan("a", ["id", "name", "other"]), plan("b", ["id"])],
        new Map()
    );
    assert.equal(count, 3);
    assert.deepEqual(set(), [
        ["public.a.id", "4"],
        ["public.a.other", "7"],
        ["public.b.id", "2"]
    ]);
    // the next value is above the one that was set
    for (const { sql } of matching("setval(")) {
        assert.match(sql, /setval\(\$1::regclass, \$2::bigint, true\)/);
    }
});

test("passes a quoted table name", async () => {
    const { client, matching } = target();
    await resetSequences(
        client,
        [plan("resourcePolicies", ["resourcePolicyId"])],
        new Map()
    );
    // the second argument is a plain column name
    assert.deepEqual(matching("pg_get_serial_sequence")[0].values, [
        '"resourcePolicies"',
        "resourcePolicyId"
    ]);
});

test("applies the mark only to the rowid alias column", async () => {
    const { client, set } = target({
        sequences: { "a.id": "4", "a.other": "7" }
    });
    await resetSequences(
        client,
        [plan("a", ["id", "other"])],
        new Map([["a", 100n]])
    );
    assert.deepEqual(set(), [
        ["public.a.id", "100"],
        ["public.a.other", "7"]
    ]);
});

// which column SQLite counted is unknown then, and too high does no harm
test("applies the mark to every sequence column when the primary key does not name one", async () => {
    for (const primaryKey of [[], ["id", "other"], ["name"]]) {
        const { client, set } = target({
            sequences: { "a.id": "4", "a.other": "7" }
        });
        await resetSequences(
            client,
            [plan("a", ["name", "id", "other"], primaryKey)],
            new Map([["a", 100n]])
        );
        assert.deepEqual(set(), [
            ["public.a.id", "100"],
            ["public.a.other", "100"]
        ]);
    }
});

test("keeps every digit beyond 2^53", async () => {
    const { client, set } = target({
        sequences: { "a.id": "9007199254740993", "b.id": "1" }
    });
    await resetSequences(
        client,
        [plan("a", ["id"]), plan("b", ["id"])],
        new Map([["b", 9223372036854775806n]])
    );
    assert.deepEqual(set(), [
        ["public.a.id", "9007199254740993"],
        ["public.b.id", "9223372036854775806"]
    ]);
});

test("resetSequences skips setval for an empty table", async () => {
    const { client, set } = target({ sequences: { "a.id": null } });
    assert.equal(
        await resetSequences(client, [plan("a", ["id"])], new Map()),
        0
    );
    assert.deepEqual(set(), []);
});

test("a sequence failure names table and column but no value", async () => {
    const { client } = target({
        sequences: { "a.id": "4" },
        fail: (sql) =>
            sql.includes("setval(") && {
                code: "22003",
                message: "setval: value SECRET is out of bounds"
            }
    });
    await assert.rejects(
        resetSequences(client, [plan("a", ["id"])], new Map()),
        (error: Error) => {
            assert.match(error.message, /a\.id.*22003/);
            assert.equal(error.cause, undefined);
            assert.doesNotMatch(inspect(error), /SECRET/);
            return true;
        }
    );
});

test("truncate empties all planned tables in one statement", async () => {
    const { client, matching } = target();
    await truncateTarget(client, [
        plan("orgs", ["orgId"]),
        plan("resourcePolicies", ["resourcePolicyId"])
    ]);
    assert.deepEqual(
        matching("TRUNCATE").map(({ sql }) => sql),
        ['TRUNCATE TABLE "orgs", "resourcePolicies" RESTART IDENTITY CASCADE']
    );
});

test("truncate never names versionMigrations", async () => {
    const { client, matching } = target();
    await truncateTarget(client, [
        plan("versionMigrations", ["version"]),
        plan("orgs", ["orgId"])
    ]);
    const [statement] = matching("TRUNCATE");
    assert.match(statement.sql, /"orgs"/);
    assert.doesNotMatch(statement.sql, /versionMigrations/);
});

test("truncate of no tables runs no statement", async () => {
    const { client, calls } = target();
    await truncateTarget(client, []);
    await truncateTarget(client, [plan("versionMigrations", ["version"])]);
    assert.deepEqual(calls, []);
});

test("truncate refuses when CASCADE would empty a table outside the plan", async () => {
    const { client, matching } = target({
        reached: { '"requestAuditLog"': true, '"emptyLog"': false }
    });
    await assert.rejects(
        truncateTarget(client, [plan("orgs", ["orgId"])]),
        (error: Error) => {
            assert.match(error.message, /"requestAuditLog"/);
            assert.doesNotMatch(error.message, /emptyLog/);
            return true;
        }
    );
    assert.deepEqual(matching("TRUNCATE"), []);
    // asked for the planned tables, with quoted names
    assert.deepEqual(matching("pg_constraint")[0].values, [['"orgs"']]);
});

test("truncate goes on when the reached table is empty", async () => {
    const { client, matching } = target({ reached: { '"emptyLog"': false } });
    await truncateTarget(client, [plan("orgs", ["orgId"])]);
    assert.equal(matching("TRUNCATE").length, 1);
});

test("analyzeTarget analyzes the current database and does not vacuum", async () => {
    const { client, calls } = target();
    await analyzeTarget(client);
    assert.deepEqual(
        calls.map(({ sql }) => sql),
        ["ANALYZE"]
    );
});

test("a truncate or analyze failure names the action and the code only", async () => {
    const cases: [string, (client: Client) => Promise<void>, RegExp][] = [
        [
            "TRUNCATE",
            (client) => truncateTarget(client, [plan("orgs", ["orgId"])]),
            /emptying the target failed \(code 55P03\)/
        ],
        ["ANALYZE", analyzeTarget, /ANALYZE failed \(code 55P03\)/]
    ];
    for (const [statement, run, expected] of cases) {
        const { client } = target({
            fail: (sql) =>
                sql.startsWith(statement) && {
                    code: "55P03",
                    message: "SECRET",
                    detail: "SECRET"
                }
        });
        await assert.rejects(run(client), (error: Error) => {
            assert.match(error.message, expected);
            assert.equal(error.cause, undefined);
            assert.doesNotMatch(inspect(error), /SECRET/);
            return true;
        });
    }
});

// A skipped table starts empty, but readers such as a log stream cursor keep
// the last id they saw.
test("resetSequences applies the mark to a table outside the plan", async () => {
    const { client, set } = target({
        existing: ["requestAuditLog"],
        sequences: { "requestAuditLog.id": null }
    });
    const count = await resetSequences(
        client,
        [],
        new Map([["requestAuditLog", 500000n]])
    );
    assert.equal(count, 1);
    assert.deepEqual(set(), [["public.requestAuditLog.id", "500000"]]);
});

test("resetSequences skips a marked table that the target does not have", async () => {
    const { client, calls } = target({ sequences: { "userDomains.id": "1" } });
    assert.equal(
        await resetSequences(client, [], new Map([["userDomains", 7n]])),
        0
    );
    assert.deepEqual(
        calls.map(({ values }) => values),
        [['"userDomains"']]
    );
});

test("resetSequences handles a planned table once and leaves the journal alone", async () => {
    const { client, set, calls } = target({
        existing: ["a", "versionMigrations"],
        sequences: { "a.id": "4", "versionMigrations.id": "1" }
    });
    await resetSequences(
        client,
        [plan("a", ["id"])],
        new Map([
            ["a", 9n],
            ["versionMigrations", 9n]
        ])
    );
    assert.deepEqual(set(), [["public.a.id", "9"]]);
    assert.ok(
        calls.every(({ sql }) => !sql.includes("versionMigrations")),
        "no statement reads the journal"
    );
    assert.ok(calls.every(({ values }) => !String(values).includes("version")));
});

function typed(
    table: string,
    kinds: Record<string, "int4" | "int8" | "text">,
    primaryKey: string[]
): TableCopyPlan {
    return {
        ...plan(table, Object.keys(kinds), primaryKey),
        columns: Object.entries(kinds).map(([name, kind]) => ({
            name,
            kind,
            notNull: false
        }))
    };
}

test("a high water mark beyond int4 is an error before the copy", () => {
    const plans = [typed("a", { id: "int4", other: "int4" }, ["id"])];
    const findings = checkHighWaterMarks(
        plans,
        new Map([["a", 2147483648n]]),
        new Map()
    );
    assert.equal(findings.length, 1);
    const [{ code, severity, table, column, message }] = findings;
    assert.deepEqual(
        [code, severity, table, column],
        ["SEQUENCE_OUT_OF_RANGE", "error", "a", "id"]
    );
    assert.match(message, /a\.id/);
    assert.doesNotMatch(message, /2147483648/);
});

test("a high water mark that fits is no finding", () => {
    const plans = [
        typed("a", { id: "int4" }, ["id"]),
        typed("b", { id: "int8", other: "int4" }, ["id"]),
        typed("c", { id: "int4" }, ["id"])
    ];
    const marks = new Map([
        ["a", 2147483647n],
        ["b", 9007199254740993n],
        ["skipped", 9007199254740993n]
    ]);
    assert.deepEqual(checkHighWaterMarks(plans, marks, new Map()), []);
});

// resetSequences gives every sequence column the mark then
test("every int4 column is checked when the primary key does not name one", () => {
    for (const primaryKey of [[], ["id", "other"], ["name"]]) {
        const plans = [
            typed("a", { name: "text", id: "int4", other: "int4" }, primaryKey)
        ];
        const findings = checkHighWaterMarks(
            plans,
            new Map([["a", 2147483648n]]),
            new Map()
        );
        assert.deepEqual(
            findings.map(({ column }) => column),
            ["id", "other"]
        );
    }
});

// The sequence columns of the target, as introspectPg reports them.
function targetTable(
    name: string,
    columns: [string, string, boolean][]
): [string, TableMeta] {
    return [
        name,
        {
            name,
            columns: columns.map(([column, type, autoIncrement]) => ({
                name: column,
                type,
                autoIncrement,
                notNull: true,
                hasDefault: autoIncrement
            })),
            primaryKey: [],
            uniques: [],
            foreignKeys: []
        }
    ];
}

// resetSequences gives the mark of a table outside the plan to its sequences
test("a mark beyond int4 of a table outside the plan is an error too", () => {
    const catalog = new Map([
        targetTable("skipped", [
            ["id", "integer", true],
            ["other", "integer", false]
        ]),
        targetTable("wide", [["id", "bigint", true]]),
        targetTable("versionMigrations", [["id", "integer", true]])
    ]);
    const marks = new Map(
        ["skipped", "wide", "versionMigrations", "userDomains"].map((table) => [
            table,
            2147483648n
        ])
    );
    const findings = checkHighWaterMarks([], marks, catalog);
    assert.deepEqual(
        findings.map(({ code, severity, table, column }) => [
            code,
            severity,
            table,
            column
        ]),
        [["SEQUENCE_OUT_OF_RANGE", "error", "skipped", "id"]]
    );
    assert.deepEqual(
        checkHighWaterMarks([], new Map([["skipped", 2147483647n]]), catalog),
        []
    );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import {
    buildInsertSql,
    buildSelectSql,
    copyTable,
    describePgError
} from "./copy";
import { loadDrizzleCatalog } from "./catalog";
import type { TableCopyPlan } from "./preflight";
import { columnKinds } from "./typePairs";
import { columnKey } from "./types";

const plan: TableCopyPlan = {
    table: "resources",
    columns: [
        { name: "resourceId", kind: "int4", notNull: true },
        { name: "we\"ird'name", kind: "text", notNull: false }
    ],
    primaryKey: ["resourceId"],
    uniques: [],
    foreignKeys: []
};

type Batch = {
    rows: number;
    first: bigint;
    last: bigint;
    json: string | Buffer;
};

// Answers the sizing statement and the JSON statement from the given batches.
function source(batches: Batch[], log: string[] = []) {
    const calls: { sql: string; parameters: unknown[] }[] = [];
    let current = 0;
    const db = {
        inTransaction: false,
        exec: (sql: string) => {
            log.push(`sqlite ${sql}`);
            db.inTransaction = sql === "BEGIN";
        },
        prepare: (sql: string) => {
            const statement = {
                safeIntegers: () => statement,
                get: (...parameters: unknown[]) => {
                    calls.push({ sql, parameters });
                    if (sql.includes("json_group_array")) {
                        return {
                            json: Buffer.from(batches[current++].json as string)
                        };
                    }
                    const batch = batches[current];
                    return batch
                        ? {
                              rows: BigInt(batch.rows),
                              first: batch.first,
                              last: batch.last
                          }
                        : { rows: 0n, first: null, last: null };
                }
            };
            return statement;
        }
    };
    return { db: db as unknown as Database, calls };
}

// counts: the rowCount of each INSERT, by default what the batches hold
function target(
    fail: (sql: string, values?: unknown[]) => unknown = () => 0,
    counts: number[] = [2, 1],
    statements: string[] = []
) {
    const client = {
        query: async (sql: string, values?: unknown[]) => {
            statements.push(sql.startsWith("INSERT") ? String(values) : sql);
            const error = fail(sql, values);
            if (error) {
                throw error;
            }
            const insert = sql.startsWith("INSERT");
            return { rows: [], rowCount: insert ? counts.shift() : null };
        }
    } as unknown as Client;
    return { client, statements };
}

const batches: Batch[] = [
    { rows: 2, first: 1n, last: 2n, json: "[1]" },
    { rows: 1, first: 9007199254740993n, last: 9007199254740993n, json: "[2]" }
];

const pgError = {
    code: "23505",
    constraint: "resources_pkey",
    message: "duplicate SECRET1",
    detail: "Key (name)=(SECRET2) already exists.",
    where: "JSON data: SECRET3"
};

test("insert lists columns explicitly on both sides", () => {
    const columns = `"resourceId", "we""ird'name"`;
    assert.equal(
        buildInsertSql(plan),
        `INSERT INTO "resources" (${columns}) SELECT ${columns} ` +
            `FROM json_populate_recordset(NULL::"resources", $1::json)`
    );
});

test("select pages by rowid without OFFSET", () => {
    const { first, next } = buildSelectSql(plan);
    for (const sql of [first, next]) {
        assert.match(sql, /json_group_array\(json_object\(/);
        assert.match(sql, /'we"ird''name', "we""ird'name"/);
        assert.match(sql, /ORDER BY _rowid_ LIMIT \?/);
        assert.doesNotMatch(sql, /OFFSET|SELECT \*/);
    }
    assert.doesNotMatch(first, /_rowid_ > \?/);
    assert.match(next, /_rowid_ > \?/);
});

test("select filters excluded rowids", () => {
    const { first, next } = buildSelectSql(plan);
    for (const sql of [first, next]) {
        assert.match(
            sql,
            /_rowid_ NOT IN \(SELECT value FROM json_each\(@excluded\)\)/
        );
    }
});

test("copyTable passes excluded rowids with every digit", async () => {
    const { db, calls } = source(batches);
    await copyTable(
        db,
        target().client,
        plan,
        2,
        new Set([3n, 9007199254740995n])
    );
    for (const { parameters } of calls) {
        const named = parameters.at(-1) as { excluded: string };
        assert.equal(named.excluded, "[3,9007199254740995]");
    }
});

test("copyTable pages after the last rowid of the batch before", async () => {
    const { db, calls } = source(batches);
    await copyTable(db, target().client, plan, 5000, new Set());
    // sizing by the batch size, then JSON by the rows that fit
    assert.deepEqual(
        calls.map(({ parameters }) => parameters.slice(0, -1)),
        [[5000], [2], [2n, 5000], [2n, 1], [9007199254740993n, 5000]]
    );
    // the JSON statement ends at the last rowid the sizing statement saw
    assert.deepEqual(
        [calls[1], calls[3]].map(
            ({ parameters }) => (parameters.at(-1) as { last: bigint }).last
        ),
        [2n, 9007199254740993n]
    );
});

// LIMIT 0 would copy nothing and report success, a negative one has no limit
test("copyTable rejects a batch size that is not a positive integer", async () => {
    for (const batchSize of [0, -1, 1.5, NaN, 2 ** 53]) {
        const { db } = source(batches);
        const { client, statements } = target();
        await assert.rejects(
            copyTable(db, client, plan, batchSize, new Set()),
            /batch size/
        );
        assert.deepEqual(statements, []);
    }
});

test("copyTable commits once per batch and returns the row count", async () => {
    const { db } = source(batches);
    const { client, statements } = target();
    assert.equal(await copyTable(db, client, plan, 2, new Set()), 3);
    assert.deepEqual(statements, [
        "SET statement_timeout = 0",
        "BEGIN",
        "[1]",
        "COMMIT",
        "BEGIN",
        "[2]",
        "COMMIT"
    ]);
});

test("copyTable rolls back the failing batch and rethrows", async () => {
    const { db } = source(batches);
    const { client, statements } = target(
        (_sql, values) => values?.[0] === "[2]" && pgError
    );
    await assert.rejects(
        copyTable(db, client, plan, 2, new Set()),
        (error: Error) => {
            assert.match(error.message, /resources/);
            assert.match(error.message, /23505/);
            assert.match(error.message, /9007199254740993/);
            assert.equal(error.cause, undefined);
            assert.doesNotMatch(inspect(error), /SECRET/);
            return true;
        }
    );
    assert.deepEqual(statements.slice(-3), ["BEGIN", "[2]", "ROLLBACK"]);
});

test("a failing rollback does not hide the first error", async () => {
    const { db } = source(batches);
    const { client } = target((sql, values) => {
        if (sql === "ROLLBACK") {
            return new Error("connection lost");
        }
        return values && pgError;
    });
    await assert.rejects(
        copyTable(db, client, plan, 2, new Set()),
        /23505.*resources_pkey/
    );
});

test("a failure to build the JSON names table and rowids", async () => {
    const { db } = source(batches);
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (sql.includes("json_group_array")) {
            statement.get = () => {
                throw Object.assign(new Error("SECRET"), {
                    code: "SQLITE_TOOBIG"
                });
            };
        }
        return statement;
    }) as Database["prepare"];
    await assert.rejects(
        copyTable(db, target().client, plan, 2, new Set()),
        (error: Error) => {
            assert.match(error.message, /resources.*1 to 2.*SQLITE_TOOBIG/);
            assert.doesNotMatch(inspect(error), /SECRET/);
            return true;
        }
    );
});

// One batch whose JSON statement returns the given bytes, whatever they are.
function answering(json: Buffer): Database {
    return source([{ ...batches[0], json }]).db;
}

test("the JSON leaves SQLite as bytes", () => {
    const { first, next } = buildSelectSql(plan);
    for (const sql of [first, next]) {
        assert.match(
            sql,
            /^SELECT CAST\(json_group_array\(.* AS BLOB\) AS "json"/
        );
    }
});

test("invalid UTF-8 fails the batch before anything is written", async () => {
    const json = Buffer.concat([
        Buffer.from('[{"a":"SECRET'),
        Buffer.from([0xc3, 0x28]),
        Buffer.from('"}]')
    ]);
    const { client, statements } = target();
    await assert.rejects(
        copyTable(answering(json), client, plan, 2, new Set()),
        (error: Error) => {
            assert.match(error.message, /resources.*1 to 2.*INVALID_UTF8/);
            assert.doesNotMatch(inspect(error), /SECRET/);
            return true;
        }
    );
    assert.ok(!statements.includes("BEGIN"));
    assert.ok(!statements.some((statement) => statement.includes("SECRET")));
});

test("a replacement character of the source is copied", async () => {
    const { client, statements } = target();
    const json = '[{"a":"\uFFFD"}]';
    await copyTable(answering(Buffer.from(json)), client, plan, 2, new Set());
    assert.ok(statements.includes(json));
});

test("the JSON statement is bounded by the last rowid of the batch", () => {
    const { first, next } = buildSelectSql(plan);
    for (const sql of [first, next]) {
        assert.match(sql, /_rowid_ <= @last/);
    }
});

test("the sizing statement pages, filters and bounds by bytes", async () => {
    const { db, calls } = source(batches);
    await copyTable(db, target().client, plan, 2, new Set());
    const [first, , next] = calls.map(({ sql }) => sql);
    for (const sql of [first, next]) {
        assert.match(sql, /"copy:before" < 16777216$/);
        assert.match(
            sql,
            /_rowid_ NOT IN \(SELECT value FROM json_each\(@excluded\)\)/
        );
        // a row of NULLs still costs its keys: 10 + 8 and 11 + 8 bytes
        assert.match(sql, /, 37 \+ coalesce\(octet_length\("resourceId"\)/);
    }
    assert.doesNotMatch(first, /_rowid_ > \?/);
    assert.match(next, /_rowid_ > \?/);
});

test("copyTable reads a table in one read transaction", async () => {
    const log: string[] = [];
    const { db } = source(batches, log);
    const { client } = target(undefined, [2, 1], log);
    await copyTable(db, client, plan, 2, new Set());
    assert.equal(log[0], "SET statement_timeout = 0");
    assert.equal(log[1], "sqlite BEGIN");
    assert.equal(log.at(-1), "sqlite ROLLBACK");
    assert.equal(log.filter((entry) => entry.startsWith("sqlite")).length, 2);
});

test("a failed batch ends the read transaction", async () => {
    const log: string[] = [];
    const { db } = source(batches, log);
    const { client } = target((_sql, values) => values && pgError);
    await assert.rejects(copyTable(db, client, plan, 2, new Set()));
    assert.equal(log.at(-1), "sqlite ROLLBACK");
});

test("a transaction of the caller is left open", async () => {
    const log: string[] = [];
    const { db } = source(batches, log);
    Object.assign(db, { inTransaction: true });
    await copyTable(db, target().client, plan, 2, new Set());
    assert.ok(!log.some((entry) => entry.startsWith("sqlite")));
});

test("an aborted copy commits the current batch and reads no further", async () => {
    const log: string[] = [];
    const { db } = source(batches, log);
    const controller = new AbortController();
    const { client, statements } = target((sql) => {
        if (sql.startsWith("INSERT")) {
            controller.abort();
        }
    });
    await assert.rejects(
        copyTable(db, client, plan, 2, new Set(), controller.signal),
        /copy of resources was interrupted/
    );
    assert.deepEqual(statements.slice(1), ["BEGIN", "[1]", "COMMIT"]);
    assert.equal(log.at(-1), "sqlite ROLLBACK");
});

test("copyTable fails a batch that inserts fewer rows than it read", async () => {
    const { db } = source(batches);
    const { client, statements } = target(undefined, [1]);
    await assert.rejects(
        copyTable(db, client, plan, 2, new Set()),
        /resources.*1 to 2.*ROW_COUNT_MISMATCH.*phase insert/
    );
    assert.deepEqual(statements.slice(1), ["BEGIN", "[1]", "ROLLBACK"]);
});

test("a failure during insert or commit names its phase", async () => {
    for (const [phase, statement] of [
        ["insert", "INSERT"],
        ["commit", "COMMIT"]
    ]) {
        const { db } = source(batches);
        const { client } = target(
            (sql) => sql.startsWith(statement) && pgError
        );
        await assert.rejects(
            copyTable(db, client, plan, 2, new Set()),
            (error: Error) => {
                assert.match(error.message, new RegExp(`phase ${phase}`));
                assert.equal(
                    /unknown whether this batch was committed/.test(
                        error.message
                    ),
                    phase === "commit"
                );
                return true;
            }
        );
    }
});

test("a failure to build the JSON is in phase read", async () => {
    await assert.rejects(
        copyTable(
            answering(Buffer.from([0xff])),
            target().client,
            plan,
            2,
            new Set()
        ),
        /INVALID_UTF8\) in phase read$/
    );
});

test("prepare and sizing errors carry table, code and phase only", async () => {
    const fail = () => {
        throw Object.assign(new Error("SECRET"), { code: "SQLITE_ERROR" });
    };
    for (const phase of ["prepare", "read"]) {
        const { db } = source(batches);
        const prepare = db.prepare.bind(db);
        db.prepare = ((sql: string) => {
            if (phase === "prepare") {
                fail();
            }
            const statement = prepare(sql);
            statement.get = fail;
            return statement;
        }) as Database["prepare"];
        await assert.rejects(
            copyTable(db, target().client, plan, 2, new Set()),
            (error: Error) => {
                assert.equal(
                    error.message,
                    `copy of resources failed (code SQLITE_ERROR) in phase ${phase}`
                );
                assert.doesNotMatch(inspect(error), /SECRET/);
                return true;
            }
        );
    }
});

// SQLite writes a REAL with 15 significant digits, which is enough for float4
// only. A wider target column would silently lose digits.
test("every real column of the target is float4", () => {
    const pg = loadDrizzleCatalog("pg");
    const kinds = columnKinds(pg, loadDrizzleCatalog("sqlite"));
    let seen = 0;
    for (const table of pg.values()) {
        for (const { name, type } of table.columns) {
            const isFloat = /Real|Double|Numeric|Decimal/.test(type);
            if (isFloat || kinds.get(columnKey(table.name, name)) === "real") {
                assert.equal(type, "PgReal", `${table.name}.${name}`);
                seen++;
            }
        }
    }
    assert.ok(seen > 0);
});

test("error description contains code, table and constraint", () => {
    const text = describePgError(
        { code: "23502", column: "name", constraint: "resources_name_check" },
        "resources",
        [1n, 9n]
    );
    for (const part of [
        "resources",
        "1 to 9",
        "23502",
        "column name",
        "constraint resources_name_check"
    ]) {
        assert.ok(text.includes(part), part);
    }
});

test("error description never contains row values", () => {
    const text = describePgError(
        {
            code: "22P02",
            message: 'invalid input syntax for type boolean: "SECRET1"',
            detail: "Failing row contains (SECRET2)",
            where: "JSON data: SECRET3"
        },
        "resources",
        [1n, 9n]
    );
    assert.doesNotMatch(text, /SECRET/);
    assert.doesNotMatch(describePgError("SECRET", "a", [1n, 1n]), /SECRET/);
});

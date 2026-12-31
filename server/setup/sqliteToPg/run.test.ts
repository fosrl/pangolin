// The whole flow against fakes that answer the statements of the tool from the
// Drizzle catalogs. No database is created; the source "file" is an empty
// file, because the journal check looks at the file system.
import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import { loadDrizzleCatalog } from "./catalog";
import { HELP, parseArgs, UsageError, type Options } from "./args";
import { runMigration, type MigrationDeps } from "./run";
import { APP_VERSION } from "../../lib/consts";

const directory = mkdtempSync(join(tmpdir(), "sqlite-to-pg-"));
const sqlitePath = join(directory, "db.sqlite");
writeFileSync(sqlitePath, "");
after(() => rmSync(directory, { recursive: true }));

const noEnv = {} as NodeJS.ProcessEnv;
const PASSWORD = "SECRETPASSWORD";
const pgUrl = `postgres://pangolin:${PASSWORD}@db.invalid:5432/pangolin`;

const options: Options = {
    sqlitePath,
    pgUrl,
    batchSize: 5000,
    skipTables: [],
    acceptLoss: [],
    dropRows: [],
    allowLoggedValues: false,
    truncate: false,
    dryRun: false
};

const pgCatalog = loadDrizzleCatalog("pg");
const sqliteCatalog = loadDrizzleCatalog("sqlite");

const PG_TYPES: Record<string, string> = {
    PgVarchar: "character varying",
    PgText: "text",
    PgInteger: "integer",
    PgSerial: "integer",
    PgBigInt53: "bigint",
    PgBigSerial53: "bigint",
    PgBoolean: "boolean",
    PgReal: "real"
};
const SQLITE_TYPES: Record<string, string> = {
    SQLiteText: "text",
    SQLiteInteger: "integer",
    SQLiteBoolean: "integer",
    SQLiteReal: "real"
};

type World = {
    // rows per table
    source: Record<string, number>;
    target: Record<string, number>;
    emptySource?: boolean;
    sequences?: [string, string][];
    // rowids every exclusion rule finds
    excludedIds?: string[];
    // what the INSERT really leaves in the target, if not what it reports
    lost?: number;
    onInsert?: () => void;
    // called while the source runs its integrity check
    onIntegrity?: () => void;
    // tables that TRUNCATE ... CASCADE would reach, quoted as regclass does
    reached?: string[];
    connectError?: unknown;
    queryError?: (sql: string) => unknown;
    closeError?: boolean;
    // a NOT NULL column without default that only the target has
    requiredColumn?: [string, string];
    // newest journal entry of each side, by default the version of the tool
    sourceVersion?: string;
    targetVersion?: string;
    // what current_setting() answers to a user who may not change it
    logSettings?: Record<string, string>;
};

const QUIET = {
    log_min_messages: "warning",
    log_statement: "none",
    log_min_duration_statement: "-1",
    log_min_duration_sample: "-1",
    log_statement_sample_rate: "1",
    log_transaction_sample_rate: "0",
    log_parameter_max_length: "-1"
};

const denied = (sql: string) =>
    /^SET log_(?!parameter_max_length_on_error)/.test(sql) &&
    Object.assign(new Error("permission denied"), { code: "42501" });

function fakes(world: World) {
    const statements: string[] = [];
    const sourceLog: string[] = [];
    let copying = "";

    const nameOf = (sql: string) => sql.match(/FROM "(\w+)"/)![1];
    const sizeSql = /SELECT count\(\*\) AS "rows"/;

    const db = {
        inTransaction: false,
        exec(sql: string) {
            sourceLog.push(sql);
            db.inTransaction = sql === "BEGIN";
        },
        close() {
            sourceLog.push("close");
            if (world.closeError) {
                throw new Error("close failed");
            }
        },
        function() {},
        pragma(name: string) {
            const answers: Record<string, unknown[]> = {
                encoding: [{ encoding: "UTF-8" }],
                journal_mode: [{ journal_mode: "delete" }],
                integrity_check: [{ integrity_check: "ok" }]
            };
            if (name === "integrity_check") {
                world.onIntegrity?.();
            }
            return answers[name];
        },
        prepare(sql: string) {
            const statement = {
                safeIntegers: () => statement,
                all(name?: unknown): unknown[] {
                    if (sql.includes("pragma_table_xinfo")) {
                        const table = sqliteCatalog.get(name as string)!;
                        return table.columns.map((column) => ({
                            name: column.name,
                            type: SQLITE_TYPES[column.type],
                            notnull: column.notNull ? 1 : 0,
                            dflt_value: null,
                            pk: table.primaryKey.indexOf(column.name) + 1,
                            hidden: 0
                        }));
                    }
                    if (sql.includes("FROM sqlite_master")) {
                        return world.emptySource
                            ? []
                            : [...sqliteCatalog.keys()].map((table) => ({
                                  name: table,
                                  sql: ""
                              }));
                    }
                    if (sql.includes("FROM sqlite_sequence")) {
                        return (world.sequences ?? []).map(([name, seq]) => ({
                            name,
                            seq
                        }));
                    }
                    if (sql.includes(`FROM "versionMigrations"`)) {
                        return [
                            { version: world.sourceVersion ?? APP_VERSION }
                        ];
                    }
                    if (sql.includes("AS id")) {
                        return (world.excludedIds ?? []).map((id) => ({ id }));
                    }
                    return [];
                },
                get(): unknown {
                    if (sql.includes("name = 'sqlite_sequence'")) {
                        return world.sequences && { found: 1 };
                    }
                    if (sizeSql.test(sql)) {
                        const table = nameOf(
                            sql.slice(sql.indexOf("_rowid_ AS"))
                        );
                        const rows = copying === table ? 0 : count(table);
                        copying = table;
                        return {
                            rows: BigInt(rows),
                            first: 1n,
                            last: BigInt(rows)
                        };
                    }
                    if (sql.includes("json_group_array")) {
                        return { json: Buffer.from("[]") };
                    }
                    if (sql.startsWith("SELECT count(*) AS n, count(")) {
                        const rows = world.source[nameOf(sql)] ?? 0;
                        return new Proxy({}, { get: () => rows });
                    }
                    // the data checks: nothing wrong
                    return new Proxy({}, { get: () => 0 });
                }
            };
            return statement;
        }
    };

    // rows of the source minus those a rule leaves out
    const count = (table: string) => {
        const rows = world.source[table] ?? 0;
        return rows && rows - (world.excludedIds?.length ?? 0);
    };

    const tables = [...pgCatalog.values()];
    const client = {
        async query(sql: string) {
            statements.push(sql);
            const failure = world.queryError?.(sql);
            if (failure) {
                throw failure;
            }
            const answer = (
                rows: unknown[],
                rowCount: number | null = null
            ) => ({ rows, rowCount });
            if (sql.includes("information_schema.columns")) {
                const columns = tables.flatMap((table) =>
                    table.columns.map((column) => ({
                        table_name: table.name,
                        column_name: column.name,
                        data_type: PG_TYPES[column.type],
                        is_nullable: column.notNull ? "NO" : "YES",
                        column_default: column.type.includes("Serial")
                            ? "nextval('sequence')"
                            : column.hasDefault
                              ? "default"
                              : null,
                        is_identity: "NO",
                        character_maximum_length: column.maxLength ?? null
                    }))
                );
                if (world.requiredColumn) {
                    const [table_name, column_name] = world.requiredColumn;
                    columns.push({
                        table_name,
                        column_name,
                        data_type: "text",
                        is_nullable: "NO",
                        column_default: null,
                        is_identity: "NO",
                        character_maximum_length: null
                    });
                }
                return answer(columns);
            }
            if (sql.includes("c.contype IN ('p', 'f')")) {
                return answer(
                    tables.flatMap((table) => [
                        ...(table.primaryKey.length
                            ? [
                                  {
                                      table_name: table.name,
                                      contype: "p",
                                      columns: table.primaryKey
                                  }
                              ]
                            : []),
                        ...table.foreignKeys.map((key) => ({
                            table_name: table.name,
                            contype: "f",
                            ref_table: key.refTable,
                            columns: key.columns,
                            ref_columns: key.refColumns
                        }))
                    ])
                );
            }
            if (sql.includes("FROM pg_index")) {
                return answer(
                    tables.flatMap((table) =>
                        table.uniques.map((unique) => ({
                            table_name: table.name,
                            columns: unique.columns,
                            predicate: unique.where ?? null,
                            is_unique: true,
                            is_primary: false
                        }))
                    )
                );
            }
            if (sql.startsWith("SELECT current_setting")) {
                return answer([{ ...QUIET, ...world.logSettings }]);
            }
            if (sql.startsWith("SELECT version")) {
                return answer([
                    { version: world.targetVersion ?? APP_VERSION }
                ]);
            }
            if (sql.includes(`"versionMigrations"`)) {
                return answer([{ found: true }]);
            }
            const counted = sql.match(
                /count\(\*\)::text AS n FROM public\."(\w+)"/
            );
            if (counted) {
                return answer([{ n: String(world.target[counted[1]] ?? 0) }]);
            }
            if (sql.startsWith("INSERT")) {
                const table = sql.match(/INSERT INTO "(\w+)"/)![1];
                const rows = count(table);
                world.target[table] = rows - (world.lost ?? 0);
                world.onInsert?.();
                return answer([], rows);
            }
            if (sql.startsWith("TRUNCATE")) {
                world.target = {};
            }
            if (sql.includes("pg_get_serial_sequence($1, $2)")) {
                return answer([{ name: null }]);
            }
            if (sql.includes("to_regclass($1) IS NOT NULL")) {
                return answer([{ found: false }]);
            }
            if (sql.startsWith("WITH RECURSIVE")) {
                return answer((world.reached ?? []).map((name) => ({ name })));
            }
            const existing = sql.match(
                /SELECT EXISTS \(SELECT 1 FROM "(\w+)"\)/
            );
            if (existing) {
                return answer([{ found: !!world.target[existing[1]] }]);
            }
            return answer([]);
        },
        async end() {
            statements.push("end");
            if (world.closeError) {
                throw new Error("close failed");
            }
        }
    };

    const deps: MigrationDeps = {
        openSource: () => db as unknown as Database,
        connectTarget: async () => {
            if (world.connectError) {
                throw world.connectError;
            }
            return client as unknown as Client;
        }
    };
    return { deps, statements, sourceLog };
}

function capture(t: TestContext): string[] {
    const lines: string[] = [];
    const collect = (...parts: unknown[]) => {
        lines.push(
            parts
                .map((part) =>
                    typeof part === "string" ? part : inspect(part)
                )
                .join(" ")
        );
    };
    for (const method of ["log", "error", "warn", "info"] as const) {
        t.mock.method(console, method, collect);
    }
    return lines;
}

const writes = (statements: string[]) =>
    statements.filter((sql) =>
        /^(INSERT|TRUNCATE|UPDATE|DELETE|ALTER|DROP|CREATE|BEGIN|ANALYZE)|setval/.test(
            sql
        )
    );

test("requires --sqlite and a connection string", () => {
    assert.throws(() => parseArgs(["--pg", pgUrl], noEnv), {
        name: "UsageError",
        message: /--sqlite/
    });
    assert.throws(() => parseArgs(["--sqlite", "db"], noEnv), {
        name: "UsageError",
        message: /--pg|POSTGRES_CONNECTION_STRING/
    });
});

test("reads the connection string from the environment", () => {
    const env = {
        POSTGRES_CONNECTION_STRING: pgUrl
    } as unknown as NodeJS.ProcessEnv;
    assert.equal(parseArgs(["--sqlite", "db"], env).pgUrl, pgUrl);
    assert.equal(
        parseArgs(["--sqlite", "db", "--pg", "postgres://other"], env).pgUrl,
        "postgres://other"
    );
});

test("every option is read, the repeatable ones more than once", () => {
    assert.deepEqual(
        parseArgs(
            [
                "--sqlite=db",
                "--pg",
                "url",
                "--batch-size",
                "10",
                "--skip-table",
                "a",
                "--skip-table=b",
                "--accept-loss",
                "c.d",
                "--accept-loss",
                "e",
                "--drop-rows",
                "sites:ORPHAN",
                "--drop-rows",
                "orgs:BAD_INT4",
                "--allow-logged-values",
                "--truncate",
                "--dry-run"
            ],
            noEnv
        ),
        {
            sqlitePath: "db",
            pgUrl: "url",
            batchSize: 10,
            skipTables: ["a", "b"],
            acceptLoss: ["c.d", "e"],
            dropRows: [
                { table: "sites", code: "ORPHAN" },
                { table: "orgs", code: "BAD_INT4" }
            ],
            allowLoggedValues: true,
            truncate: true,
            dryRun: true
        }
    );
    const defaults = parseArgs(["--sqlite", "db", "--pg", "url"], noEnv);
    assert.equal(defaults.batchSize, 5000);
    assert.equal(defaults.allowLoggedValues, false);
    assert.equal(defaults.truncate, false);
    assert.equal(defaults.dryRun, false);
});

test("usage errors are one line and never quote a stray argument", () => {
    const base = ["--sqlite", "db", "--pg", "url"];
    const cases = [
        ["--nope"],
        [pgUrl],
        [`--${pgUrl}`],
        [`--pgg=${pgUrl}`],
        [`--truncate=${pgUrl}`],
        ["--drop-rows", pgUrl],
        ["--drop-rows", "sites:NOPE"],
        ["--batch-size"],
        ["--batch-size", "0"],
        ["--batch-size", "-1"],
        ["--batch-size", "1.5"],
        ["--batch-size", "1e3"],
        ["--batch-size", "99999999999999999999"],
        ["--skip-table", "--truncate"],
        ["--skip-table="],
        ["--sqlite", "other"],
        ["--truncate", "--truncate"]
    ];
    for (const extra of cases) {
        assert.throws(
            () => parseArgs([...base, ...extra], noEnv),
            (error: Error) => {
                assert.ok(error instanceof UsageError, extra.join(" "));
                assert.doesNotMatch(error.message, /\n/);
                assert.doesNotMatch(error.message, new RegExp(PASSWORD));
                return true;
            },
            extra.join(" ")
        );
    }
});

test("help names every option and warns about --pg", () => {
    for (const text of [
        "--sqlite",
        "--pg",
        "POSTGRES_CONNECTION_STRING",
        "--batch-size",
        "--skip-table",
        "--accept-loss",
        "--drop-rows",
        "--allow-logged-values",
        "--truncate",
        "--dry-run",
        "--help",
        "process list",
        "64"
    ]) {
        assert.ok(HELP.includes(text), text);
    }
});

test("help states what the run does not protect", () => {
    const text = HELP.replace(/\s+/g, " ");
    for (const sentence of [
        "superuser",
        "server log",
        "password hashes and keys",
        "Without sslmode in the connection string the transfer is not encrypted",
        "can remove rows that restrict access, such as blocking rules",
        "Never point the tool at the database file a running Pangolin uses, not even for a dry run"
    ]) {
        assert.ok(text.includes(sentence), sentence);
    }
});

test("a complete run copies, moves sequences, analyzes and recounts", async (t) => {
    const lines = capture(t);
    const world: World = { source: { orgs: 3 }, target: {} };
    const { deps, statements, sourceLog } = fakes(world);
    assert.equal(await runMigration(options, deps), 0, lines.join("\n"));
    const output = lines.join("\n");
    assert.match(output, /orgs: 3 rows in \d+\.\d s/);
    assert.match(output, /orgs +3 +0 +3 +ok/);
    assert.ok(writes(statements).some((sql) => sql.startsWith("INSERT")));
    assert.ok(statements.includes("ANALYZE"));
    assert.ok(!statements.some((sql) => sql.startsWith("TRUNCATE")));
    // one read transaction around the whole run, closed at the end
    assert.deepEqual(sourceLog, ["BEGIN", "close"]);
    assert.equal(statements.at(-1), "end");
});

test("preflight errors return 2 without a write", async (t) => {
    const lines = capture(t);
    // a source without any table
    const world: World = { source: {}, target: {}, emptySource: true };
    const { deps, statements, sourceLog } = fakes(world);
    assert.equal(await runMigration(options, deps), 2);
    assert.deepEqual(writes(statements), []);
    assert.match(lines.join("\n"), /MISSING_TABLE/);
    assert.equal(sourceLog.at(-1), "close");
    assert.equal(statements.at(-1), "end");
});

const OTHER_VERSIONS: [string, World][] = [
    ["SOURCE_NEWER", { source: {}, target: {}, sourceVersion: "99.0.0" }],
    ["SOURCE_OLDER", { source: {}, target: {}, sourceVersion: "1.0.0" }],
    ["TARGET_VERSION", { source: {}, target: {}, targetVersion: "99.0.0" }],
    ["TARGET_VERSION", { source: {}, target: {}, targetVersion: "1.0.0" }]
];

for (const [code, world] of OTHER_VERSIONS) {
    const version = world.sourceVersion ?? world.targetVersion;
    test(`${code} for version ${version} returns 2 without a write`, async (t) => {
        const lines = capture(t);
        const { deps, statements } = fakes(world);
        assert.equal(await runMigration(options, deps), 2);
        assert.deepEqual(writes(statements), []);
        assert.match(lines.join("\n"), new RegExp(`error +${code}`));
    });
}

test("data findings return 2 without a write, all of them at once", async (t) => {
    const lines = capture(t);
    const world: World = { source: { orgs: 3 }, target: { orgs: 1 } };
    const { deps, statements } = fakes(world);
    const code = await runMigration(
        { ...options, skipTables: ["nosuchtable"] },
        deps
    );
    assert.equal(code, 2);
    assert.deepEqual(writes(statements), []);
    const output = lines.join("\n");
    assert.match(output, /UNKNOWN_OPTION_NAME/);
    assert.match(output, /TARGET_NOT_EMPTY.*--truncate/);
});

test("--truncate empties the target and then copies", async (t) => {
    capture(t);
    const world: World = { source: { orgs: 3 }, target: { orgs: 3 } };
    const { deps, statements } = fakes(world);
    assert.equal(await runMigration({ ...options, truncate: true }, deps), 0);
    const written = writes(statements);
    assert.ok(written[0].startsWith("TRUNCATE"));
});

test("--truncate says that a table outside the copy keeps its rows", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: {},
        target: { clientPostureSnapshots: 2 }
    };
    const { deps } = fakes(world);
    await runMigration({ ...options, truncate: true, dryRun: true }, deps);
    assert.match(
        lines.join("\n"),
        /warning +TARGET_NOT_EMPTY.*clientPostureSnapshots holds 2 rows.*keeps/
    );
});

test("a dry run reports the counts and writes nothing", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: { orgs: 3 },
        target: {},
        excludedIds: ["1"]
    };
    const { deps, statements } = fakes(world);
    const code = await runMigration(
        {
            ...options,
            dryRun: true,
            allowLoggedValues: true,
            truncate: true,
            dropRows: [{ table: "orgs", code: "BAD_TEXT" }]
        },
        deps
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.deepEqual(writes(statements), []);
    const output = lines.join("\n");
    assert.match(output, /orgs +3 +1 +2/);
    assert.match(output, /DROPPED_ROWS.*orgs.*1 rows.*BAD_TEXT/);
});

test("a count that differs after the copy returns 1", async (t) => {
    const lines = capture(t);
    const world: World = { source: { orgs: 3 }, target: {}, lost: 1 };
    const { deps } = fakes(world);
    assert.equal(await runMigration(options, deps), 1);
    assert.match(lines.join("\n"), /orgs .*MISMATCH, expected 3/);
});

test("a high water mark above int4 stops the run before a write", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: {},
        target: {},
        sequences: [["sites", "3000000000"]]
    };
    const { deps, statements } = fakes(world);
    assert.equal(await runMigration(options, deps), 2);
    assert.match(lines.join("\n"), /SEQUENCE_OUT_OF_RANGE/);
    assert.deepEqual(writes(statements), []);
});

test("a mark above int4 of a skipped table stops the run too", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: {},
        target: {},
        sequences: [["sites", "3000000000"]]
    };
    const { deps, statements } = fakes(world);
    const code = await runMigration(
        { ...options, truncate: true, skipTables: ["sites"] },
        deps
    );
    assert.equal(code, 2);
    assert.match(lines.join("\n"), /SEQUENCE_OUT_OF_RANGE.*sites\.siteId/);
    assert.deepEqual(writes(statements), []);
});

test("no output contains the connection string", async (t) => {
    const lines = capture(t);
    const leak = (code?: string) =>
        Object.assign(new TypeError(`invalid ${pgUrl}`), {
            input: pgUrl,
            detail: pgUrl,
            ...(code && { code })
        });
    const worlds: World[] = [
        { source: {}, target: {}, connectError: leak("ERR_INVALID_URL") },
        { source: {}, target: {}, connectError: new Error(`no ${pgUrl}`) },
        {
            source: {},
            target: {},
            queryError: (sql) =>
                sql.includes("information_schema") && leak("42501")
        },
        {
            source: { orgs: 1 },
            target: {},
            queryError: (sql) => sql.startsWith("INSERT") && leak("23505")
        },
        {
            source: {},
            target: {},
            queryError: (sql) => sql === "ANALYZE" && leak()
        }
    ];
    for (const world of worlds) {
        assert.equal(await runMigration(options, fakes(world).deps), 3);
    }
    await runMigration(
        { ...options, skipTables: [pgUrl] },
        fakes({ source: {}, target: {} }).deps
    );
    const output = lines.join("\n");
    assert.doesNotMatch(output, new RegExp(PASSWORD));
    assert.doesNotMatch(output, /db\.invalid/);
    assert.match(output, /connect.*ERR_INVALID_URL/);
    assert.match(output, /code 42501/);
});

test("a failure while writing says that the target is incomplete", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: { orgs: 1 },
        target: {},
        queryError: (sql) =>
            sql.startsWith("INSERT") &&
            Object.assign(new Error("ROWVALUE"), { code: "23505" })
    };
    assert.equal(await runMigration(options, fakes(world).deps), 3);
    const output = lines.join("\n");
    assert.match(output, /copy of orgs failed.*23505/);
    assert.match(output, /incomplete.*--truncate/);
    assert.doesNotMatch(output, /ROWVALUE/);
});

test("a source that does not exist returns 3 with a clear message", async (t) => {
    const lines = capture(t);
    const { deps, statements } = fakes({ source: {}, target: {} });
    const missing = join(directory, "missing.sqlite");
    assert.equal(
        await runMigration({ ...options, sqlitePath: missing }, deps),
        3
    );
    assert.match(lines.join("\n"), /source file does not exist/);
    assert.deepEqual(statements, []);
});

test("a journal next to the source stops before it is opened", async (t) => {
    const lines = capture(t);
    const file = join(directory, "hot.sqlite");
    writeFileSync(file, "");
    writeFileSync(`${file}-journal`, "x");
    const { deps, sourceLog, statements } = fakes({ source: {}, target: {} });
    assert.equal(await runMigration({ ...options, sqlitePath: file }, deps), 2);
    assert.match(lines.join("\n"), /SOURCE_HOT_JOURNAL/);
    assert.deepEqual(sourceLog, []);
    assert.deepEqual(statements, []);
});

// opening a WAL database on a read only mount fails, so the header has to say it
test("a source in WAL mode stops before it is opened", async (t) => {
    const lines = capture(t);
    const file = join(directory, "wal.sqlite");
    writeFileSync(file, sqliteHeader(2));
    const { deps, sourceLog, statements } = fakes({ source: {}, target: {} });
    assert.equal(await runMigration({ ...options, sqlitePath: file }, deps), 2);
    assert.match(lines.join("\n"), /SOURCE_WAL/);
    assert.match(lines.join("\n"), /nothing was written/);
    assert.deepEqual(sourceLog, []);
    assert.deepEqual(statements, []);
});

// the first 100 bytes of a database file; 1 is a rollback journal, 2 is WAL
function sqliteHeader(version: number): Buffer {
    const header = Buffer.alloc(100);
    header.write("SQLite format 3\0", "latin1");
    header[18] = version;
    header[19] = version;
    return header;
}

test("a failing close does not change the exit code", async (t) => {
    capture(t);
    const world: World = { source: {}, target: {}, closeError: true };
    assert.equal(await runMigration(options, fakes(world).deps), 0);
});

// the test runner listens too and would end the run
function isolate(t: TestContext, signal: "SIGINT" | "SIGTERM") {
    const others = process.listeners(signal);
    process.removeAllListeners(signal);
    t.after(() => others.forEach((listener) => process.on(signal, listener)));
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    test(`${signal} stops after the current batch with exit code 3`, async (t) => {
        const lines = capture(t);
        isolate(t, signal);

        const world: World = {
            source: { orgs: 3, domains: 2 },
            target: {},
            onInsert: () => {
                process.emit(signal);
                world.onInsert = undefined;
            }
        };
        const { deps, statements } = fakes(world);
        assert.equal(await runMigration(options, deps), 3);
        const inserts = statements.filter((sql) => sql.startsWith("INSERT"));
        assert.equal(inserts.length, 1);
        assert.ok(statements.includes("COMMIT"));
        assert.ok(!statements.includes("ANALYZE"));
        assert.match(
            lines.join("\n"),
            new RegExp(`interrupted by ${signal}.*incomplete`)
        );
        assert.equal(process.listenerCount(signal), 0);
    });
}

test("--truncate that would reach a table outside the copy stops in the checks", async (t) => {
    const lines = capture(t);
    for (const dryRun of [false, true]) {
        lines.length = 0;
        const world: World = {
            source: { orgs: 3 },
            target: { orgs: 3, requestAuditLog: 5 },
            reached: ['"requestAuditLog"']
        };
        const { deps, statements } = fakes(world);
        const code = await runMigration(
            {
                ...options,
                truncate: true,
                dryRun,
                skipTables: ["requestAuditLog"]
            },
            deps
        );
        const output = lines.join("\n");
        assert.equal(code, 2, output);
        assert.deepEqual(writes(statements), []);
        assert.match(
            output,
            /error +TRUNCATE_BLOCKED.*"requestAuditLog".*empty it by hand/
        );
        assert.doesNotMatch(output, /keeps them/);
        assert.doesNotMatch(output, /incomplete/);
    }
});

test("a non empty target table outside the copy is not helped by --truncate", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: {},
        target: { orgs: 1, clientPostureSnapshots: 2 }
    };
    const { deps } = fakes(world);
    assert.equal(await runMigration(options, deps), 2);
    const output = lines.join("\n");
    assert.match(output, /orgs holds 1 rows \(--truncate\)/);
    assert.match(
        output,
        /clientPostureSnapshots holds 2 rows.*not part of the copy.*by hand.*keeps/
    );
    assert.doesNotMatch(output, /clientPostureSnapshots holds 2 rows \(--/);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    // a real signal: it is only seen if the run gives the event loop a turn
    test(`${signal} during a check ends the run before any write`, async (t) => {
        const lines = capture(t);
        isolate(t, signal);
        const world: World = {
            source: { orgs: 3 },
            target: { orgs: 3 },
            onIntegrity: () => process.kill(process.pid, signal)
        };
        const { deps, statements } = fakes(world);
        const code = await runMigration({ ...options, truncate: true }, deps);
        assert.equal(code, 3, lines.join("\n"));
        assert.deepEqual(writes(statements), []);
        assert.match(
            lines.join("\n"),
            new RegExp(`interrupted by ${signal}: nothing was written`)
        );
        assert.equal(process.listenerCount(signal), 0);
    });
}

test("a signal during the last read ends the run before the first write", async (t) => {
    const lines = capture(t);
    isolate(t, "SIGTERM");
    let sent = false;
    const world: World = {
        source: { orgs: 3 },
        target: { orgs: 3 },
        queryError: (sql) => {
            if (!sent && sql.includes("count(*)::text")) {
                sent = true;
                process.kill(process.pid, "SIGTERM");
            }
            return undefined;
        }
    };
    const { deps, statements } = fakes(world);
    assert.equal(await runMigration({ ...options, truncate: true }, deps), 3);
    assert.deepEqual(writes(statements), []);
    assert.match(lines.join("\n"), /SIGTERM: nothing was written/);
});

test("a failing first truncate says that the target is unchanged", async (t) => {
    const lines = capture(t);
    const world: World = {
        source: { orgs: 1 },
        target: { orgs: 1 },
        queryError: (sql) =>
            sql.startsWith("TRUNCATE") &&
            Object.assign(new Error("x"), { code: "55P03" })
    };
    const { deps } = fakes(world);
    assert.equal(await runMigration({ ...options, truncate: true }, deps), 3);
    const output = lines.join("\n");
    assert.match(output, /55P03/);
    assert.match(output, /the target is unchanged/);
    assert.doesNotMatch(output, /incomplete/);
});

test("a failure or a signal after the sequences says that the rows are copied", async (t) => {
    const lines = capture(t);
    isolate(t, "SIGINT");
    const hooks: ((sql: string) => unknown)[] = [
        (sql) =>
            sql === "ANALYZE" &&
            Object.assign(new Error("x"), { code: "55P03" }),
        (sql) => {
            if (sql === "ANALYZE") {
                process.emit("SIGINT");
            }
            return undefined;
        }
    ];
    for (const queryError of hooks) {
        lines.length = 0;
        const { deps } = fakes({
            source: { orgs: 1 },
            target: {},
            queryError
        });
        assert.equal(await runMigration(options, deps), 3);
        const output = lines.join("\n");
        assert.match(
            output,
            /all rows were copied, but the verification did not finish/
        );
        assert.doesNotMatch(output, /incomplete/);
    }
});

test("a required column only the target has stops before a write", async (t) => {
    const lines = capture(t);
    const { deps, statements } = fakes({
        source: { orgs: 1 },
        target: {},
        requiredColumn: ["orgs", "addedLater"]
    });
    assert.equal(await runMigration(options, deps), 2);
    assert.match(lines.join("\n"), /REQUIRED_COLUMN.*orgs\.addedLater/);
    assert.deepEqual(writes(statements), []);
});

test("the server log is told to keep no value before anything is sent", async (t) => {
    capture(t);
    const { deps, statements } = fakes({ source: { orgs: 1 }, target: {} });
    assert.equal(await runMigration(options, deps), 0);
    assert.deepEqual(statements.slice(0, 11), [
        "SET log_parameter_max_length_on_error = 0",
        "SET debug_print_parse = off",
        "SET debug_print_rewritten = off",
        "SET debug_print_plan = off",
        "SET log_min_messages = fatal",
        "SET log_min_error_statement = panic",
        "SET log_statement = 'none'",
        "SET log_min_duration_statement = -1",
        "SET log_min_duration_sample = -1",
        "SET log_transaction_sample_rate = 0",
        "SET log_parameter_max_length = 0"
    ]);
    assert.ok(!statements.some((sql) => sql.includes("current_setting")));
});

test("without the right to set it, the run goes on and says what follows", async (t) => {
    const lines = capture(t);
    const { deps, statements } = fakes({
        source: { orgs: 1 },
        target: {},
        queryError: denied
    });
    assert.equal(await runMigration(options, deps), 0);
    const warnings = lines.filter((line) => line.includes("server log"));
    assert.equal(warnings.length, 1);
    // any user may keep the parameters out of errors, so that is tried first
    assert.equal(statements[0], "SET log_parameter_max_length_on_error = 0");
    assert.ok(statements.includes("SET search_path = public"));
});

const LOGGING: [string, Record<string, string>][] = [
    ["log_statement", { log_statement: "all" }],
    ["log_statement", { log_statement: "mod" }],
    ["log_min_duration_statement", { log_min_duration_statement: "0" }],
    ["log_min_duration_statement", { log_min_duration_statement: "250ms" }],
    ["log_min_duration_sample", { log_min_duration_sample: "1s" }],
    ["log_transaction_sample_rate", { log_transaction_sample_rate: "0.1" }]
];

for (const [name, logSettings] of LOGGING) {
    test(`a server that logs by ${JSON.stringify(logSettings)} stops a user who cannot turn it off`, async (t) => {
        const lines = capture(t);
        const { deps, statements } = fakes({
            source: { orgs: 1 },
            target: {},
            queryError: denied,
            logSettings
        });
        assert.equal(await runMigration(options, deps), 2);
        assert.match(
            lines.join("\n"),
            new RegExp(`error +SERVER_LOG_VALUES.*\\(${name}\\)`)
        );
        assert.ok(!statements.some((sql) => /^(INSERT|TRUNCATE)/.test(sql)));
    });
}

const HARMLESS: Record<string, string>[] = [
    { log_statement: "ddl" },
    { log_statement: "all", log_min_messages: "fatal" },
    { log_statement: "all", log_parameter_max_length: "0" },
    { log_min_duration_sample: "1s", log_statement_sample_rate: "0" }
];

for (const logSettings of HARMLESS) {
    test(`${JSON.stringify(logSettings)} logs no value and does not stop the run`, async (t) => {
        capture(t);
        const { deps } = fakes({
            source: { orgs: 1 },
            target: {},
            queryError: denied,
            logSettings
        });
        assert.equal(await runMigration(options, deps), 0);
    });
}

test("--allow-logged-values copies and still says what is logged", async (t) => {
    const lines = capture(t);
    const { deps, statements } = fakes({
        source: { orgs: 1 },
        target: {},
        queryError: denied,
        logSettings: { log_statement: "all" }
    });
    assert.equal(
        await runMigration({ ...options, allowLoggedValues: true }, deps),
        0
    );
    assert.match(lines.join("\n"), /warning +SERVER_LOG_VALUES/);
    assert.ok(statements.some((sql) => sql.startsWith("INSERT")));
});

test("another failure of that statement ends the run", async (t) => {
    capture(t);
    const { deps } = fakes({
        source: { orgs: 1 },
        target: {},
        queryError: (sql) =>
            sql.startsWith("SET log_min") &&
            Object.assign(new Error("broken"), { code: "57P01" })
    });
    assert.equal(await runMigration(options, deps), 3);
});

test("a name in an error message cannot forge a line", async (t) => {
    const lines = capture(t);
    const { deps } = fakes({
        source: {},
        target: {},
        queryError: (sql) =>
            sql.includes("information_schema") &&
            new Error('mismatch "a\u001b[2J\nall match"')
    });
    assert.equal(await runMigration(options, deps), 3);
    assert.ok(
        lines.includes('error: mismatch "a\\x1b[2J\\x0aall match"'),
        lines.join("\n")
    );
});

test("a connection error without a code gives a hint", async (t) => {
    const lines = capture(t);
    const { deps } = fakes({
        source: {},
        target: {},
        connectError: new Error(`bad ${pgUrl}`)
    });
    assert.equal(await runMigration(options, deps), 3);
    assert.match(
        lines.join("\n"),
        /cannot connect.*check host, port, user and password; percent-encode special characters in the URL/
    );
});

test("empty tables are summed up in one line", async (t) => {
    const lines = capture(t);
    const { deps } = fakes({ source: { orgs: 3 }, target: {} });
    assert.equal(await runMigration(options, deps), 0);
    const output = lines.join("\n");
    assert.match(output, /orgs: 3 rows in/);
    assert.match(output, /^\d+ tables are empty, nothing to copy$/m);
    assert.doesNotMatch(output, /: 0 rows in/);
});

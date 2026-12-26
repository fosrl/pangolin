// The order of a run: check everything, then copy, then count again.
//
// No output of this file holds the connection string or a value of a row. An
// error that carries a code is reduced to that code, because its message may
// quote either.
import SQLite, { type Database } from "better-sqlite3";
import { Client } from "pg";
import { APP_VERSION } from "../../lib/consts";
import type { Options } from "./args";
import { loadDrizzleCatalog } from "./catalog";
import { copyTable } from "./copy";
import { defineFunctions } from "./dataChecks";
import {
    checkEncoding,
    checkHotJournal,
    checkIntegrity,
    checkJournalMode,
    checkTargetEmpty,
    checkTargetJournal,
    checkWithoutRowid
} from "./environmentChecks";
import { resolveExclusions } from "./exclusions";
import {
    analyzeTarget,
    checkHighWaterMarks,
    checkTruncateReach,
    resetSequences,
    truncateTarget
} from "./finalize";
import {
    introspectPg,
    introspectSqlite,
    readSourceCounts,
    readSqliteSequences,
    readTargetCounts
} from "./introspect";
import {
    checkRequiredColumns,
    checkSchema,
    checkSourceVersion,
    finding,
    isIgnored,
    planCopy,
    type Finding,
    type TableCopyPlan
} from "./preflight";
import { buildReport, formatFindings, formatTable, printable } from "./report";
import { columnKinds } from "./typePairs";
import type { Catalog } from "./types";

export type MigrationDeps = {
    openSource(path: string): Database;
    connectTarget(url: string): Promise<Client>;
};

const defaultDeps: MigrationDeps = {
    openSource: (path) =>
        new SQLite(path, { readonly: true, fileMustExist: true }),
    async connectTarget(connectionString) {
        const client = new Client({ connectionString });
        // without a listener a lost connection ends the process on the spot;
        // the next query reports it instead
        client.on("error", () => {});
        await client.connect();
        return client;
    }
};

// A run: what it was asked to do, how it prints, and where it is.
type Run = {
    options: Options;
    out(text: string): void;
    err(text: string): void;
    // what is being done, for the error message
    step: string;
    // how far the run got, for what it says when it does not finish
    stage: keyof typeof OUTCOMES;
    signal: AbortSignal;
    findings: Finding[];
};

const OUTCOMES = {
    checking: "nothing was written",
    untouched: "nothing was written, the target is unchanged",
    partial: "the target is incomplete, run again with --truncate",
    copied: "all rows were copied, but the verification did not finish"
};

// Lets a signal that arrived during a long synchronous call take effect. Two
// turns, because the first setImmediate may run before the event loop has
// looked for signals again.
async function pause(signal: AbortSignal): Promise<void> {
    await new Promise<void>((resolve) =>
        setImmediate(() => setImmediate(resolve))
    );
    signal.throwIfAborted();
}

type Checked = {
    plans: TableCopyPlan[];
    excluded: Map<string, Set<bigint>>;
    rowCounts: Map<string, number>;
    sequences: Map<string, bigint>;
    pgLive: Catalog;
};

function hasError(findings: Finding[]): boolean {
    return findings.some(({ severity }) => severity === "error");
}

// Rows in a table that is not copied survive --truncate, so say so. blocked
// names the tables that already have their own error for this.
function targetFindings(
    counts: Map<string, number>,
    plans: TableCopyPlan[],
    truncate: boolean,
    blocked: Set<string | undefined>
): Finding[] {
    const planned = new Set(plans.map(({ table }) => table));
    return checkTargetEmpty(counts, truncate)
        .filter(({ table }) => !blocked.has(table))
        .map((entry) => {
            if (planned.has(entry.table!)) {
                return entry;
            }
            const rows = `target table ${entry.table} holds ${entry.count} rows, it is not part of the copy`;
            return {
                ...entry,
                message: truncate
                    ? `${rows} and keeps them`
                    : `${rows}: empty it by hand, or run with --truncate, which keeps its rows`
            };
        });
}

// PostgreSQL writes a rejected row into its own log: "DETAIL: Failing row
// contains (...)". Above the level of an error it logs neither that nor the
// statement. A FATAL on this session, such as a termination, is still logged:
// only PANIC keeps the statement off it, and no bound batch goes with an error.
// Any user may set the last, the others take a superuser; the run does not
// depend on them.
async function keepRowsOutOfServerLog(run: Run, client: Client): Promise<void> {
    await client.query("SET log_parameter_max_length_on_error = 0");
    try {
        await client.query("SET log_min_messages = fatal");
        await client.query("SET log_min_error_statement = panic");
    } catch (error) {
        if ((error as { code?: unknown }).code !== "42501") {
            throw error;
        }
        run.err(
            "warning: not a superuser, so a rejected row can appear with its values in the PostgreSQL server log"
        );
    }
}

// Reads only. Fills run.findings and returns nothing if the schemas are too
// far apart to look at the data.
async function check(
    run: Run,
    db: Database,
    client: Client
): Promise<Checked | undefined> {
    const { options, findings } = run;
    run.step = "checking the source and the target";
    run.out("checking the schemas");
    findings.push(...checkEncoding(db), ...checkIntegrity(db));
    await pause(run.signal);
    const sqliteLive = introspectSqlite(db);
    const pgLive = await introspectPg(client);
    const copied = [...sqliteLive.keys()].filter(
        (table) =>
            pgLive.has(table) &&
            !isIgnored(table) &&
            !options.skipTables.includes(table)
    );
    const pgExpected = loadDrizzleCatalog("pg");
    const sqliteExpected = loadDrizzleCatalog("sqlite");
    findings.push(
        ...checkWithoutRowid(db, copied),
        ...(await checkTargetJournal(client, APP_VERSION)),
        ...checkSchema(pgExpected, pgLive, "pg"),
        ...checkRequiredColumns(pgLive, sqliteLive, options.skipTables),
        ...checkSchema(sqliteExpected, sqliteLive, "sqlite")
    );
    run.step = "reading the migration journal of the source";
    findings.push(...checkSourceVersion(db, APP_VERSION));
    if (hasError(findings)) {
        return undefined;
    }

    run.step = "checking the data";
    run.out("checking the data");
    const { rowCounts, nonNullCounts } = readSourceCounts(
        db,
        sqliteLive,
        options.skipTables
    );
    await pause(run.signal);
    const planned = planCopy({
        pgExpected,
        pgLive,
        sqliteLive,
        kinds: columnKinds(pgExpected, sqliteExpected),
        rowCounts,
        nonNullCounts,
        skipTables: options.skipTables,
        acceptLoss: options.acceptLoss
    });
    findings.push(...planned.findings);
    const { plans } = planned;
    const exclusions = resolveExclusions(db, plans, options.dropRows);
    await pause(run.signal);
    const sequences = readSqliteSequences(db);
    findings.push(
        ...exclusions.findings,
        ...exclusions.dropped.map(({ table, code, rows }) =>
            finding(
                "DROPPED_ROWS",
                "warning",
                table,
                `${table}: ${rows} rows left out by --drop-rows ${table}:${code}`,
                { count: rows }
            )
        ),
        ...checkHighWaterMarks(plans, sequences, pgLive)
    );
    run.step = "counting the target rows";
    const counts = await readTargetCounts(client, pgLive);
    const reach = options.truncate
        ? await checkTruncateReach(client, plans)
        : [];
    findings.push(
        ...reach,
        ...targetFindings(
            counts,
            plans,
            options.truncate,
            new Set(reach.map(({ table }) => table))
        )
    );
    return {
        plans,
        excluded: exclusions.excluded,
        rowCounts,
        sequences,
        pgLive
    };
}

function countsToCopy({ plans, rowCounts, excluded }: Checked): string {
    const rows = plans
        .map(({ table }) => ({
            table,
            source: rowCounts.get(table)!,
            dropped: excluded.get(table)?.size ?? 0
        }))
        .filter(({ source }) => source > 0);
    return formatTable([
        ["table", "source", "dropped", "to copy"],
        ...rows.map(({ table, source, dropped }) => [
            table,
            source,
            dropped,
            source - dropped
        ])
    ]);
}

// Everything that writes, and the recount. Returns the exit code.
async function migrate(
    run: Run,
    db: Database,
    client: Client,
    checked: Checked
): Promise<number> {
    const { options, signal } = run;
    const { plans, excluded, rowCounts, sequences, pgLive } = checked;
    // signals arrive while a query is awaited and take effect here
    const proceed = (step: string) => {
        signal.throwIfAborted();
        run.step = step;
    };

    run.stage = "untouched";
    if (options.truncate) {
        proceed("emptying the target");
        await truncateTarget(client, plans);
        run.stage = "partial";
    }
    const inserted = new Map<string, number>();
    let empty = 0;
    for (const plan of plans) {
        proceed(`copying ${plan.table}`);
        run.stage = "partial";
        const started = Date.now();
        const rows = await copyTable(
            db,
            client,
            plan,
            options.batchSize,
            excluded.get(plan.table) ?? new Set(),
            signal
        );
        inserted.set(plan.table, rows);
        if (rows === 0 && rowCounts.get(plan.table) === 0) {
            empty++;
            continue;
        }
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        run.out(`${plan.table}: ${rows} rows in ${seconds} s`);
    }
    run.out(`${empty} tables are empty, nothing to copy`);
    proceed("moving the sequences");
    const moved = await resetSequences(client, plans, sequences);
    run.stage = "copied";
    run.out(`${moved} sequences moved`);
    proceed("refreshing the statistics");
    await analyzeTarget(client);

    proceed("counting again");
    const counts = await readTargetCounts(
        client,
        new Map(plans.map(({ table }) => [table, pgLive.get(table)!]))
    );
    const rows = plans.map(({ table }) => ({
        table,
        source: rowCounts.get(table)!,
        dropped: excluded.get(table)?.size ?? 0,
        target: counts.get(table)!
    }));
    for (const { table, source, dropped } of rows) {
        const copied = inserted.get(table)!;
        if (copied !== source - dropped) {
            run.findings.push(
                finding(
                    "COUNT_MISMATCH",
                    "error",
                    table,
                    `${table}: ${copied} rows were inserted, expected ${source - dropped}`
                )
            );
        }
    }
    const report = buildReport(rows, run.findings);
    run.out(report.text);
    return report.ok ? 0 : 1;
}

const CONNECTING = "connecting to PostgreSQL";

// The message of our own errors is safe to print: they name tables and codes
// only. Anything else is reduced to its code.
function describe(error: unknown, step: string): string {
    const { code, message } = (error ?? {}) as Error & { code?: unknown };
    // whatever a connection error says may quote the connection string
    if (step === CONNECTING) {
        return typeof code === "string"
            ? `cannot connect to PostgreSQL (code ${code})`
            : "cannot connect to PostgreSQL: check host, port, user and password; percent-encode special characters in the URL";
    }
    if (typeof code === "string") {
        // names both tables and nothing else
        if (
            code === "SQLITE_ERROR" &&
            message.startsWith("foreign key mismatch")
        ) {
            return `${step} failed: ${message}`;
        }
        return `${step} failed (code ${code})`;
    }
    if ((error as Error | undefined)?.constructor === Error) {
        return message;
    }
    return `${step} failed (unexpected error)`;
}

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

// Turns the signals into an abort, from the start of a run: as PID 1 of a
// container the process would ignore them otherwise. A second signal acts as
// usual.
function listen(controller: AbortController): () => void {
    const listeners = SIGNALS.map((name) => {
        const listener = () => controller.abort(name);
        process.once(name, listener);
        return { name, listener };
    });
    return () =>
        listeners.forEach(({ name, listener }) =>
            process.removeListener(name, listener)
        );
}

export async function runMigration(
    options: Options,
    deps: MigrationDeps = defaultDeps
): Promise<number> {
    // should a message ever quote it, through an option value for example
    const redact = (text: string) =>
        text.replaceAll(options.pgUrl, "<connection string>");
    const controller = new AbortController();
    const run: Run = {
        options,
        // the line breaks of out() are our own: names are masked where the
        // tables and findings are formatted. An error message is one line.
        out: (text) =>
            console.log(redact(text).split("\n").map(printable).join("\n")),
        err: (text) => console.error(printable(redact(text))),
        step: "checking the source file",
        stage: "checking",
        signal: controller.signal,
        findings: []
    };
    // errors first, all of them; then the end of a run that may not write
    const refuse = () => {
        const errors = run.findings.filter(
            ({ severity }) => severity === "error"
        ).length;
        run.out(formatFindings(run.findings));
        run.err(`${errors} errors: nothing was written`);
        return 2;
    };

    let db: Database | undefined;
    let client: Client | undefined;
    const unlisten = listen(controller);
    try {
        // before the file is opened, which may try to recover it
        run.findings.push(
            ...checkHotJournal(options.sqlitePath),
            ...checkJournalMode(options.sqlitePath)
        );
        if (hasError(run.findings)) {
            return refuse();
        }
        run.step = "opening the source";
        db = deps.openSource(options.sqlitePath);
        defineFunctions(db);
        // one snapshot for the checks, the copy and the counts
        db.exec("BEGIN");
        run.step = CONNECTING;
        client = await deps.connectTarget(options.pgUrl);
        run.step = "preparing the session";
        await keepRowsOutOfServerLog(run, client);
        await client.query("SET search_path = public");
        await client.query("SET statement_timeout = 0");

        const checked = await check(run, db, client);
        await pause(run.signal);
        if (!checked || hasError(run.findings)) {
            return refuse();
        }
        if (run.findings.length > 0) {
            run.out(formatFindings(run.findings));
        }
        if (options.dryRun) {
            run.out(countsToCopy(checked));
            run.out("dry run: nothing was written");
            return 0;
        }
        return await migrate(run, db, client, checked);
    } catch (error) {
        // what was found before the failure is still worth reading; while
        // writing it has been printed already
        if (run.stage === "checking" && run.findings.length > 0) {
            run.out(formatFindings(run.findings));
        }
        const outcome = OUTCOMES[run.stage];
        if (run.signal.aborted) {
            run.err(`interrupted by ${run.signal.reason}: ${outcome}`);
            return 3;
        }
        const missing =
            run.step === "checking the source file" &&
            (error as NodeJS.ErrnoException).code === "ENOENT";
        run.err(
            `error: ${missing ? "the source file does not exist" : describe(error, run.step)}`
        );
        if (run.stage !== "checking") {
            run.err(outcome);
        }
        return 3;
    } finally {
        unlisten();
        // a failing close does not change how the run ended
        try {
            db?.close();
        } catch {}
        try {
            await client?.end();
        } catch {}
    }
}

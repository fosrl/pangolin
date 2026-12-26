// Copies one table. SQLite turns a batch of rows into one JSON text and
// PostgreSQL turns that text into rows. JavaScript checks and passes on that
// text but never parses it, so integers stay exact. Reals do not: SQLite
// writes them with 15 significant digits. That is enough for the targets, which
// are all float4, and the BAD_REAL bounds are measured for exactly this text.
// One batch is in memory at a time and every batch is one transaction.
//
// No value of a row leaves this file in an error or a log line.
import { isUtf8 } from "node:buffer";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import { quoteIdent, quoteText } from "./introspect";
import type { TableCopyPlan } from "./preflight";

// A batch ends early once its rows reach this size, so that wide rows cannot
// grow the JSON text past what Node.js and SQLite can hold. A row counts its
// keys and punctuation plus its values, and escaping makes a value at most six
// times as long. A row above the limit goes alone.
const MAX_BATCH_BYTES = 16 * 1024 * 1024;

// selected next to the columns, so it must not be the name of one
const ROWID = `"copy:rowid"`;

type Pages = { first: string; next: string };

function columnList({ columns }: TableCopyPlan): string {
    return columns.map(({ name }) => quoteIdent(name)).join(", ");
}

// The rows of one batch in rowid order, wrapped by select. The parameters are
// (limit) or (lastRowid, limit), plus @excluded as a JSON array of rowids.
// bound is a further condition on the rows.
function pages(
    plan: TableCopyPlan,
    values: string,
    select: (page: string) => string,
    bound = ""
): Pages {
    const sql = (after: string) =>
        select(
            `SELECT _rowid_ AS ${ROWID}, ${values} FROM ${quoteIdent(plan.table)} ` +
                `WHERE ${after}${bound}_rowid_ NOT IN (SELECT value FROM json_each(@excluded)) ` +
                `ORDER BY _rowid_ LIMIT ?`
        );
    return { first: sql(""), next: sql("_rowid_ > ? AND ") };
}

// Also takes @last, the last rowid of the batch.
export function buildSelectSql(plan: TableCopyPlan): Pages {
    const pairs = plan.columns
        .map(({ name }) => `${quoteText(name)}, ${quoteIdent(name)}`)
        .join(", ");
    return pages(
        plan,
        columnList(plan),
        (page) =>
            `SELECT CAST(json_group_array(json_object(${pairs})) AS BLOB) AS "json" FROM (${page})`,
        "_rowid_ <= @last AND "
    );
}

// How many of the next rows make up a batch, and their rowid range.
function buildSizeSql(plan: TableCopyPlan): Pages {
    // "name":null, is the key plus 8 bytes, also for a row full of NULL
    const keys = plan.columns.reduce(
        (sum, { name }) => sum + Buffer.byteLength(name) + 8,
        0
    );
    const bytes = [
        keys,
        ...plan.columns.map(
            ({ name }) => `coalesce(octet_length(${quoteIdent(name)}), 0)`
        )
    ].join(" + ");
    return pages(
        plan,
        `${bytes} AS "copy:bytes"`,
        (page) =>
            `SELECT count(*) AS "rows", min(${ROWID}) AS "first", max(${ROWID}) AS "last" ` +
            `FROM (SELECT ${ROWID}, sum("copy:bytes") OVER (ORDER BY ${ROWID}) - "copy:bytes" AS "copy:before" ` +
            `FROM (${page})) WHERE "copy:before" < ${MAX_BATCH_BYTES}`
    );
}

export function buildInsertSql(plan: TableCopyPlan): string {
    const table = quoteIdent(plan.table);
    const columns = columnList(plan);
    return (
        `INSERT INTO ${table} (${columns}) SELECT ${columns} ` +
        `FROM json_populate_recordset(NULL::${table}, $1::json)`
    );
}

// Code and names only: message, detail and where of a PostgreSQL error quote
// the values of rows.
export function describePgError(
    error: unknown,
    table: string,
    rowidRange: [bigint, bigint]
): string {
    const { code, column, constraint } = (error ?? {}) as Record<
        string,
        unknown
    >;
    const parts = [`code ${typeof code === "string" ? code : "unknown"}`];
    if (typeof column === "string") {
        parts.push(`column ${column}`);
    }
    if (typeof constraint === "string") {
        parts.push(`constraint ${constraint}`);
    }
    const [first, last] = rowidRange;
    return `copy of ${table} failed at rowids ${first} to ${last} (${parts.join(", ")})`;
}

// SQLite can hold text that is not UTF-8, and reading it as a string would
// replace those bytes with U+FFFD without a word. So the JSON leaves SQLite as
// bytes and is checked first.
function decode(json: Buffer): string {
    if (!isUtf8(json)) {
        throw Object.assign(new Error("text that is not UTF-8"), {
            code: "INVALID_UTF8"
        });
    }
    return json.toString("utf8");
}

type Phase = "prepare" | "read" | "insert" | "commit";

// Table, code and phase, plus the rowids once a batch is known. There is no
// cause: a caller might print it.
function failure(
    error: unknown,
    table: string,
    phase: Phase,
    rowidRange?: [bigint, bigint]
): Error {
    const { code } = (error ?? {}) as { code?: unknown };
    let text = rowidRange
        ? describePgError(error, table, rowidRange)
        : `copy of ${table} failed (code ${typeof code === "string" ? code : "unknown"})`;
    text += ` in phase ${phase}`;
    if (phase === "commit") {
        text += "; it is unknown whether this batch was committed";
    }
    return new Error(text);
}

function prepare(db: Database, { first, next }: Pages) {
    return {
        first: db.prepare(first).safeIntegers(),
        next: db.prepare(next).safeIntegers()
    };
}

// Returns the number of rows inserted. A failed batch is rolled back, the
// batches before it stay. The table is read in one transaction of the source,
// or in that of the caller. An aborted signal stops it with an error before the
// next batch.
//
// Relies on the preflight: for example, json_object would turn a blob that
// holds valid JSONB into JSON instead of failing.
export async function copyTable(
    db: Database,
    client: Client,
    plan: TableCopyPlan,
    batchSize: number,
    excluded: Set<bigint>,
    signal?: AbortSignal
): Promise<number> {
    // LIMIT 0 would copy nothing and report success, a negative one has no limit
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
        throw new Error("the batch size must be a positive integer");
    }
    const insert = buildInsertSql(plan);
    const skip = { excluded: `[${[...excluded].join()}]` };
    let size: ReturnType<typeof prepare>;
    let select: ReturnType<typeof prepare>;
    // sizing and reading have to see the same rows
    const ownTransaction = !db.inTransaction;
    try {
        await client.query("SET statement_timeout = 0");
        size = prepare(db, buildSizeSql(plan));
        select = prepare(db, buildSelectSql(plan));
        if (ownTransaction) {
            db.exec("BEGIN");
        }
    } catch (error) {
        throw failure(error, plan.table, "prepare");
    }

    try {
        let copied = 0;
        let last: bigint | undefined;
        for (;;) {
            // between batches only: a batch is committed or rolled back whole
            if (signal?.aborted) {
                throw new Error(`copy of ${plan.table} was interrupted`);
            }
            const page = last === undefined ? "first" : "next";
            const after = last === undefined ? [] : [last];
            let batch: { rows: bigint; first: bigint; last: bigint };
            try {
                batch = size[page].get(
                    ...after,
                    batchSize,
                    skip
                ) as typeof batch;
            } catch (error) {
                throw failure(error, plan.table, "read");
            }
            const rows = Number(batch.rows);
            if (rows === 0) {
                return copied;
            }
            let phase: Phase = "read";
            try {
                const { json } = select[page].get(...after, rows, {
                    ...skip,
                    last: batch.last
                }) as { json: Buffer };
                const text = decode(json);
                phase = "insert";
                await client.query("BEGIN");
                const { rowCount } = await client.query(insert, [text]);
                if (rowCount !== rows) {
                    throw Object.assign(new Error("rows are missing"), {
                        code: "ROW_COUNT_MISMATCH"
                    });
                }
                phase = "commit";
                await client.query("COMMIT");
                copied += rowCount;
            } catch (error) {
                // the first error is the one to report, also if this fails
                await client.query("ROLLBACK").catch(() => {});
                throw failure(error, plan.table, phase, [
                    batch.first,
                    batch.last
                ]);
            }
            last = batch.last;
        }
    } finally {
        // nothing was written, so this only ends the read
        if (ownTransaction && db.inTransaction) {
            db.exec("ROLLBACK");
        }
    }
}

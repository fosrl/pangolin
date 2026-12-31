// What happens around the copy: empty the target before it, then move the
// sequences past the copied ids and refresh the planner statistics.
//
// No value of a row leaves this file in an error or a log line.
import type { Client } from "pg";
import { quoteIdent } from "./introspect";
import {
    finding,
    JOURNAL,
    type Finding,
    type TableCopyPlan
} from "./preflight";
import type { Catalog } from "./types";

// The code only: a PostgreSQL message can quote values. No cause either, a
// caller might print it.
function failure(action: string, error: unknown): Error {
    const { code } = (error ?? {}) as { code?: unknown };
    return new Error(
        `${action} failed (code ${typeof code === "string" ? code : "unknown"})`
    );
}

// The value to hand to setval, after which the sequence continues above it.
// null leaves the sequence alone: there is nothing above its start to protect,
// and setval rejects values below 1.
export function sequenceValue(
    maxColumn: bigint | null,
    sqliteSeq: bigint | undefined
): bigint | null {
    let value = maxColumn ?? 0n;
    // SQLite's high water mark also covers rows that were deleted since
    if (sqliteSeq !== undefined && sqliteSeq > value) {
        value = sqliteSeq;
    }
    return value > 0n ? value : null;
}

const INT4_MAX = 2147483647n;

function outOfRange(table: string, column: string): Finding {
    return finding(
        "SEQUENCE_OUT_OF_RANGE",
        "error",
        table,
        `the SQLite high water mark of ${table}.${column} is above what an int4 column can hold`,
        { column }
    );
}

// setval rejects a mark that the column cannot hold, and resetSequences runs
// only after the whole copy. So this is to be asked before the target is
// touched. target is the catalog of the live target, which names the sequence
// columns of the tables that are not copied.
export function checkHighWaterMarks(
    plans: TableCopyPlan[],
    sqliteSequences: Map<string, bigint>,
    target: Catalog
): Finding[] {
    const findings: Finding[] = [];
    for (const plan of plans) {
        const mark = sqliteSequences.get(plan.table);
        if (mark === undefined || mark <= INT4_MAX) {
            continue;
        }
        // the columns resetSequences may give the mark to
        const [key, ...rest] = plan.primaryKey;
        const alias =
            rest.length === 0
                ? plan.columns.find(
                      ({ name, kind }) => name === key && kind !== "text"
                  )
                : undefined;
        for (const { name, kind } of alias ? [alias] : plan.columns) {
            if (kind === "int4") {
                findings.push(outOfRange(plan.table, name));
            }
        }
    }
    // the same tables resetSequences sets outside the plan
    const planned = new Set(plans.map(({ table }) => table));
    for (const [table, mark] of sqliteSequences) {
        if (planned.has(table) || table === JOURNAL || mark <= INT4_MAX) {
            continue;
        }
        for (const column of target.get(table)?.columns ?? []) {
            if (column.autoIncrement && column.type === "integer") {
                findings.push(outOfRange(table, column.name));
            }
        }
    }
    return findings;
}

// Tables outside the given ones that TRUNCATE ... CASCADE would empty with
// them, and that hold rows. The names come back quoted from regclass.
async function reachedWithRows(
    client: Client,
    tables: string[]
): Promise<string[]> {
    const reached = await client.query(
        `WITH RECURSIVE planned AS (
             SELECT to_regclass(name)::oid AS id FROM unnest($1::text[]) AS name
         ), reached AS (
             SELECT id FROM planned
             UNION
             SELECT c.conrelid FROM pg_constraint c
             JOIN reached r ON c.confrelid = r.id
             WHERE c.contype = 'f'
         )
         SELECT id::regclass::text AS name FROM reached
         WHERE id NOT IN (SELECT id FROM planned WHERE id IS NOT NULL)
         ORDER BY 1`,
        [tables]
    );
    const names: string[] = [];
    for (const { name } of reached.rows) {
        const result = await client.query(
            `SELECT EXISTS (SELECT 1 FROM ${name}) AS "found"`
        );
        if (result.rows[0].found) {
            names.push(name);
        }
    }
    return names;
}

// The planned tables, quoted, as TRUNCATE names them.
function truncated(plans: TableCopyPlan[]): string[] {
    return plans
        .filter(({ table }) => table !== JOURNAL)
        .map(({ table }) => quoteIdent(table));
}

// Asked during the checks, so that a run with --truncate which would be refused
// by truncateTarget ends before anything is written.
export async function checkTruncateReach(
    client: Client,
    plans: TableCopyPlan[]
): Promise<Finding[]> {
    const tables = truncated(plans);
    if (tables.length === 0) {
        return [];
    }
    return (await reachedWithRows(client, tables)).map((name) =>
        finding(
            "TRUNCATE_BLOCKED",
            "error",
            name.replace(/^"|"$/g, ""),
            `${name} holds rows, is not part of the copy and references a table that --truncate empties: ` +
                `empty it by hand (TRUNCATE TABLE ${name})`
        )
    );
}

// One statement, so that foreign keys between the tables do not matter. CASCADE
// is needed because an empty table that is not planned, a skipped log table for
// example, may reference a planned one.
export async function truncateTarget(
    client: Client,
    plans: TableCopyPlan[]
): Promise<void> {
    const tables = truncated(plans);
    if (tables.length === 0) {
        return;
    }
    const others = await reachedWithRows(client, tables);
    if (others.length > 0) {
        throw new Error(
            `not emptying the target: ${others.join(", ")} holds rows, is not part of the copy ` +
                `and references a table that is`
        );
    }
    try {
        // RESTART IDENTITY: what an earlier attempt left in a sequence must not
        // show in this one
        await client.query(
            `TRUNCATE TABLE ${tables.join(", ")} RESTART IDENTITY CASCADE`
        );
    } catch (error) {
        throw failure("emptying the target", error);
    }
}

type Sequence = { column: string; sequence: string };

async function plannedSequences(
    client: Client,
    plan: TableCopyPlan
): Promise<Sequence[]> {
    const table = quoteIdent(plan.table);
    const sequences: Sequence[] = [];
    for (const { name } of plan.columns) {
        // the first argument is parsed as SQL, the second one is not
        const result = await client.query(
            "SELECT pg_get_serial_sequence($1, $2) AS name",
            [table, name]
        );
        const sequence = result.rows[0].name;
        if (sequence !== null) {
            sequences.push({ column: name, sequence });
        }
    }
    return sequences;
}

// For a table without a plan. None if the target does not have it.
async function targetSequences(
    client: Client,
    table: string
): Promise<Sequence[]> {
    const name = quoteIdent(table);
    const exists = await client.query(
        `SELECT to_regclass($1) IS NOT NULL AS "found"`,
        [name]
    );
    if (!exists.rows[0].found) {
        return [];
    }
    const result = await client.query(
        `SELECT attname::text AS "column",
                pg_get_serial_sequence($1, attname::text) AS "sequence"
         FROM pg_attribute
         WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped
         ORDER BY attnum`,
        [name]
    );
    return result.rows.filter(({ sequence }) => sequence !== null);
}

// Only the alias column gets the mark, all of them if alias is undefined.
async function setSequences(
    client: Client,
    table: string,
    sequences: Sequence[],
    mark: bigint | undefined,
    alias?: string
): Promise<number> {
    let count = 0;
    for (const { column, sequence } of sequences) {
        try {
            // as text, so that a large value is not rounded on the way
            const result = await client.query(
                `SELECT max(${quoteIdent(column)})::text AS "max" FROM ${quoteIdent(table)}`
            );
            const max = result.rows[0].max;
            const value = sequenceValue(
                max === null ? null : BigInt(max),
                alias === undefined || alias === column ? mark : undefined
            );
            if (value !== null) {
                await client.query(
                    "SELECT setval($1::regclass, $2::bigint, true)",
                    [sequence, value.toString()]
                );
                count++;
            }
        } catch (error) {
            throw failure(`reset of the sequence of ${table}.${column}`, error);
        }
    }
    return count;
}

// sqliteSequences is what readSqliteSequences returns, keyed by table. Returns
// the number of sequences that were set.
export async function resetSequences(
    client: Client,
    plans: TableCopyPlan[],
    sqliteSequences: Map<string, bigint>
): Promise<number> {
    let count = 0;
    for (const plan of plans) {
        const sequences = await plannedSequences(client, plan);
        // SQLite counts for the rowid alias, which the plan does not name. It
        // is the primary key if that is one column with a sequence. Otherwise
        // every sequence gets the mark: too high does no harm, too low hands
        // out an id again.
        const [key, ...rest] = plan.primaryKey;
        const alias =
            rest.length === 0 && sequences.some(({ column }) => column === key)
                ? key
                : undefined;
        count += await setSequences(
            client,
            plan.table,
            sequences,
            sqliteSequences.get(plan.table),
            alias
        );
    }
    // A table that is not copied, a skipped log for example, needs its mark
    // too: readers such as a log stream cursor keep the last id they saw.
    const planned = new Set(plans.map(({ table }) => table));
    for (const [table, mark] of sqliteSequences) {
        if (!planned.has(table) && table !== JOURNAL) {
            const sequences = await targetSequences(client, table);
            count += await setSequences(client, table, sequences, mark);
        }
    }
    return count;
}

// The current database only. Freshly copied tables hold no dead rows, but their
// visibility map stays empty until autovacuum has run, so index-only scans still
// read the table until then. VACUUM here is not worth it: on 1.5 million log
// rows VACUUM (ANALYZE) took 50 s against 9 s for ANALYZE and 173 s of copying.
export async function analyzeTarget(client: Client): Promise<void> {
    try {
        await client.query("ANALYZE");
    } catch (error) {
        throw failure("ANALYZE", error);
    }
}

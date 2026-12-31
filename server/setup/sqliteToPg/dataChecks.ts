// Finds the rows PostgreSQL would reject, in the SQLite source and with SQL
// only. Nothing but counts and row ids leaves the database: no finding carries
// a value from a row.
import type { Database } from "better-sqlite3";
import { isUtf8 } from "node:buffer";
import { quoteIdent, quoteText } from "./introspect";
import { finding, type Finding, type TableCopyPlan } from "./preflight";

export type DataCheck = {
    code: string;
    table: string;
    column?: string;
    sql: string;
    // set for a check that looks at one row at a time, so that all of them
    // can share one scan per table
    scan?: { condition: string; kept?: string };
    // for a check over whole rows: the checks per column that name the columns,
    // run only if it finds a row
    perColumn?: DataCheck[];
    // rows the copy may or may not take: reported, but no reason to stop
    warning?: boolean;
    // named parameters of sql, condition and kept
    params?: Params;
};

export type Params = Record<string, string>;

// rows that a --drop-rows rule leaves out, by table
export type Excluded = Map<string, Set<bigint>>;

// The excluded rowids of a table as JSON text, undefined while there are none.
export type RowidLists = (table: string) => string | undefined;

type ForeignKey = TableCopyPlan["foreignKeys"][number];
type Key = TableCopyPlan["uniques"][number];

const PROBLEMS: Record<string, string> = {
    BAD_BOOLEAN: "a value that is not 0 or 1",
    BAD_INT4: "a value that is not a 32 bit integer",
    BAD_INT8: "a value that is not an integer",
    BAD_REAL: "a value that is not a number a real column can hold",
    BAD_TEXT: "a blob",
    NUL_CHARACTER: "a zero character",
    INVALID_UTF8: "text that is not UTF-8",
    TOO_LONG: "a text that is too long",
    NULL_IN_NOT_NULL: "NULL in a NOT NULL column",
    DUPLICATE_KEY: "rows repeat a key",
    ORPHAN: "rows without a parent row",
    SOURCE_FOREIGN_KEY: "rows that break a foreign key of the source"
};

// The range of a PostgreSQL real, measured against PostgreSQL 18.7 on the way
// the copy takes: SQLite writes a number into JSON with 15 digits, and that
// text is what PostgreSQL rounds. From REAL_OVERFLOW on it rounds to infinity,
// below REAL_UNDERFLOW (but not zero) to zero, and both are errors.
const REAL_OVERFLOW = 3.402823567797335e38;
const REAL_UNDERFLOW = 7.006492321624085e-46;

// PostgreSQL takes 2704 bytes in one row of a btree index, its own header
// included. A long value is compressed first, so this is only "may".
const INDEX_ROW_BYTES = 2700;

// SQLite stores whatever bytes it was given as text, and has no function that
// tells whether they are UTF-8.
export function defineFunctions(db: Database): void {
    db.function("copy_is_utf8", { deterministic: true }, (bytes) =>
        isUtf8(bytes as Buffer) ? 1 : 0
    );
}

// One call into JavaScript per row, not per value: on 1.5 million log rows this
// adds about 10 s to the scan of a table, a call for every value adds 45 s. The
// separator is ASCII, so the bytes of one value cannot complete those of the
// next one.
function utf8Condition(refs: string[]): string {
    const texts = refs.map(
        (ref) => `CASE WHEN typeof(${ref}) = 'text' THEN ${ref} END`
    );
    return `NOT copy_is_utf8(CAST(concat_ws(' ', ${texts.join(", ")}) AS BLOB))`;
}

// A list is large, so it is written once and every statement binds that string.
export function rowidLists(excluded: Excluded): RowidLists {
    const lists = new Map<string, string>();
    return (table) => {
        const rows = excluded.get(table);
        if (!rows?.size) {
            return undefined;
        }
        let list = lists.get(table);
        if (list === undefined) {
            list = `[${[...rows].join()}]`;
            lists.set(table, list);
        }
        return list;
    };
}

type Filter = { sql: string; params: Params };

// the filter that leaves the excluded rows out, undefined if there are none
function keptRows(
    rowid: string,
    name: string,
    list: string | undefined
): Filter | undefined {
    if (list === undefined) {
        return undefined;
    }
    return {
        sql: `${rowid} NOT IN (SELECT value FROM json_each(@${name}))`,
        params: { [name]: list }
    };
}

// undefined instead of an empty object: there is nothing to bind then
export function mergeParams(
    ...parts: (Params | undefined)[]
): Params | undefined {
    const params = Object.assign({}, ...parts) as Params;
    return Object.keys(params).length ? params : undefined;
}

// the arguments of get() and all() for a statement with these parameters
export function bindings(params: Params | undefined): Params[] {
    return params ? [params] : [];
}

export function whereClause(...conditions: (string | undefined)[]): string {
    const given = conditions.filter((condition) => condition !== undefined);
    return given.length ? ` WHERE ${given.join(" AND ")}` : "";
}

function valueConditions(
    { kind, notNull, maxLength }: TableCopyPlan["columns"][number],
    ref: string
): [string, string][] {
    const type = `typeof(${ref})`;
    const notInteger = `${type} NOT IN ('null', 'integer')`;
    const conditions: [string, string][] = [];
    if (kind === "bool") {
        conditions.push([
            "BAD_BOOLEAN",
            `${notInteger} OR ${ref} NOT IN (0, 1)`
        ]);
    } else if (kind === "int4") {
        conditions.push([
            "BAD_INT4",
            `${notInteger} OR ${ref} NOT BETWEEN -2147483648 AND 2147483647`
        ]);
    } else if (kind === "int8") {
        conditions.push(["BAD_INT8", notInteger]);
    } else if (kind === "real") {
        conditions.push([
            "BAD_REAL",
            `${type} NOT IN ('null', 'integer', 'real')` +
                ` OR ${ref} >= ${REAL_OVERFLOW} OR ${ref} <= -${REAL_OVERFLOW}` +
                ` OR (${ref} <> 0 AND ${ref} > -${REAL_UNDERFLOW} AND ${ref} < ${REAL_UNDERFLOW})`
        ]);
    } else {
        conditions.push(
            ["BAD_TEXT", `${type} = 'blob'`],
            ["NUL_CHARACTER", `instr(${ref}, char(0)) > 0`]
        );
    }
    if (maxLength !== undefined) {
        conditions.push(["TOO_LONG", `length(${ref}) > ${maxLength}`]);
    }
    if (notNull) {
        conditions.push(["NULL_IN_NOT_NULL", `${ref} IS NULL`]);
    }
    return conditions;
}

// Compares the way PostgreSQL will after the conversion: byte by byte, and
// text as text even if the source column holds a number. The parent column
// stays bare, so that its index can be used.
function orphanCondition(
    plan: TableCopyPlan,
    key: ForeignKey,
    parent: Filter | undefined
): string {
    const table = quoteIdent(plan.table);
    const kinds = new Map(plan.columns.map(({ name, kind }) => [name, kind]));
    const refs = key.columns.map((name) => `${table}.${quoteIdent(name)}`);
    const matches = key.columns.map((name, index) => {
        const value =
            kinds.get(name) === "text"
                ? `CAST(${refs[index]} AS TEXT)`
                : refs[index];
        return `"_parent".${quoteIdent(key.refColumns[index])} = ${value} COLLATE BINARY`;
    });
    // as with MATCH SIMPLE, a key with a NULL column is not checked
    return [
        ...refs.map((ref) => `${ref} IS NOT NULL`),
        `NOT EXISTS (SELECT 1 FROM ${quoteIdent(key.refTable)} AS "_parent"` +
            `${whereClause(...matches, parent?.sql)})`
    ].join(" AND ");
}

// The primary key first, then the uniques, as far as they are copied.
export function keysOf(plan: TableCopyPlan): Key[] {
    const copied = new Set(plan.columns.map(({ name }) => name));
    return [{ columns: plan.primaryKey }, ...plan.uniques].filter(
        ({ columns }) =>
            columns.length > 0 && columns.every((name) => copied.has(name))
    );
}

// FROM to HAVING: the groups of rows that share a key. A row with a NULL in the
// key repeats nothing, and a partial unique only covers its predicate.
export function duplicateGroups(
    plan: TableCopyPlan,
    { columns, where }: Key,
    lists: RowidLists
): { sql: string; params?: Params } {
    const table = quoteIdent(plan.table);
    const refs = columns.map((name) => `${table}.${quoteIdent(name)}`);
    const kept = keptRows(`${table}._rowid_`, "own", lists(plan.table));
    const conditions = whereClause(
        kept?.sql,
        ...refs.map((ref) => `${ref} IS NOT NULL`),
        // the predicate is qualified with the table name: no alias here
        where === undefined ? undefined : `(${where})`
    );
    const grouped = refs.map((ref) => `${ref} COLLATE BINARY`).join(", ");
    return {
        sql: `FROM ${table}${conditions} GROUP BY ${grouped} HAVING count(*) > 1`,
        ...(kept && { params: kept.params })
    };
}

// The violations SQLite itself finds, as rows of "_violation". "copied" tells
// whether every column of the broken key is one that gets copied.
export function sourceViolations(
    plan: TableCopyPlan,
    lists: RowidLists
): { from: string; kept?: string; copied: string; params?: Params } {
    const table = quoteText(plan.table);
    const names = plan.columns.map(({ name }) => quoteText(name)).join(", ");
    const kept = keptRows(`"_violation".rowid`, "own", lists(plan.table));
    return {
        from: `FROM pragma_foreign_key_check(${table}) AS "_violation"`,
        ...(kept && { kept: kept.sql, params: kept.params }),
        copied:
            `NOT EXISTS (SELECT 1 FROM pragma_foreign_key_list(${table}) AS "_key" ` +
            `WHERE "_key".id = "_violation".fkid AND "_key"."from" NOT IN (${names}))`
    };
}

// The checks of one table that look at single rows, over the rows that are not
// excluded: all of them, or only those of one code. plans is needed to tell
// whether the parent of a foreign key is copied at all.
export function rowChecks(
    plan: TableCopyPlan,
    plans: TableCopyPlan[],
    lists: RowidLists,
    only?: string
): DataCheck[] {
    const { table } = plan;
    const from = quoteIdent(table);
    const kept = keptRows(`${from}._rowid_`, "own", lists(table));
    const rowCheck = (
        code: string,
        column: string | undefined,
        condition: string,
        parent?: Filter
    ): DataCheck => {
        const params = mergeParams(kept?.params, parent?.params);
        return {
            code,
            table,
            ...(column !== undefined && { column }),
            sql: `SELECT count(*) AS n FROM ${from}${whereClause(kept?.sql, `(${condition})`)}`,
            scan: { condition, ...(kept && { kept: kept.sql }) },
            ...(params && { params })
        };
    };
    const wanted = (code: string) => only === undefined || code === only;

    const values = plan.columns.flatMap((column) =>
        valueConditions(column, `${from}.${quoteIdent(column.name)}`)
            .filter(([code]) => wanted(code))
            .map(([code, condition]) => rowCheck(code, column.name, condition))
    );
    const texts = plan.columns
        .filter(({ kind }) => kind === "text")
        .map(({ name }) => ({
            name,
            ref: `${from}.${quoteIdent(name)}`
        }));
    const encoding: DataCheck[] = [];
    if (wanted("INVALID_UTF8") && texts.length > 0) {
        encoding.push({
            ...rowCheck(
                "INVALID_UTF8",
                undefined,
                utf8Condition(texts.map(({ ref }) => ref))
            ),
            perColumn: texts.map(({ name, ref }) =>
                rowCheck("INVALID_UTF8", name, utf8Condition([ref]))
            )
        });
    }
    const orphans = (wanted("ORPHAN") ? plan.foreignKeys : []).flatMap(
        (key) => {
            // the position of the parent names its parameter
            const at = plans.findIndex((other) => other.table === key.refTable);
            if (at < 0) {
                return [];
            }
            const parent = keptRows(
                `"_parent"._rowid_`,
                `parent_${at}`,
                lists(key.refTable)
            );
            return rowCheck(
                "ORPHAN",
                key.columns.join(", "),
                orphanCondition(plan, key, parent),
                parent
            );
        }
    );
    const tooLong = (
        wanted("INDEX_ROW_TOO_LONG") ? (plan.indexes ?? []) : []
    ).map((names): DataCheck => {
        const bytes = names
            .map(
                (name) =>
                    `coalesce(octet_length(${from}.${quoteIdent(name)}), 0)`
            )
            .join(" + ");
        return {
            ...rowCheck(
                "INDEX_ROW_TOO_LONG",
                names.join(", "),
                `${bytes} > ${INDEX_ROW_BYTES}`
            ),
            warning: true
        };
    });
    return [...values, ...encoding, ...tooLong, ...orphans];
}

export function tableChecks(
    plan: TableCopyPlan,
    plans: TableCopyPlan[],
    lists: RowidLists
): DataCheck[] {
    const { table } = plan;
    const duplicates = keysOf(plan).map((key): DataCheck => {
        const groups = duplicateGroups(plan, key, lists);
        return {
            code: "DUPLICATE_KEY",
            table,
            column: key.columns.join(", "),
            // counts the rows too many, one row of each group stays
            sql:
                `SELECT coalesce(sum("size" - 1), 0) AS n FROM ` +
                `(SELECT count(*) AS "size" ${groups.sql})`,
            ...(groups.params && { params: groups.params })
        };
    });
    const violations = sourceViolations(plan, lists);
    const source = {
        code: "SOURCE_FOREIGN_KEY",
        table,
        // a row that breaks two keys counts once
        sql:
            `SELECT count(DISTINCT CASE WHEN ${violations.copied} THEN "_violation".rowid END) AS n, ` +
            `count(DISTINCT CASE WHEN NOT ${violations.copied} THEN "_violation".rowid END) AS other ` +
            `${violations.from}${whereClause(violations.kept)}`,
        ...(violations.params && { params: violations.params })
    };
    return [...rowChecks(plan, plans, lists), ...duplicates, source];
}

export function buildDataChecks(plans: TableCopyPlan[]): DataCheck[] {
    const none = rowidLists(new Map());
    return plans.flatMap((plan) => tableChecks(plan, plans, none));
}

// One statement per table for all checks that look at single rows.
function scanCounts(db: Database, checks: DataCheck[]): Map<DataCheck, number> {
    const scans = new Map<string, DataCheck[]>();
    for (const check of checks) {
        if (check.scan) {
            const key = JSON.stringify([check.table, check.scan.kept]);
            scans.set(key, [...(scans.get(key) ?? []), check]);
        }
    }
    const counts = new Map<DataCheck, number>();
    for (const group of scans.values()) {
        const selected = group.map(
            ({ scan }, index) =>
                `count(*) FILTER (WHERE ${scan!.condition}) AS n${index}`
        );
        const row = db
            .prepare(
                `SELECT ${selected.join(", ")} ` +
                    `FROM ${quoteIdent(group[0].table)}${whereClause(group[0].scan!.kept)}`
            )
            .get(
                ...bindings(mergeParams(...group.map((check) => check.params)))
            ) as Record<string, number>;
        group.forEach((check, index) => counts.set(check, row[`n${index}`]));
    }
    return counts;
}

export function runDataChecks(db: Database, checks: DataCheck[]): Finding[] {
    const counts = scanCounts(db, checks);
    // a check over whole rows that found some is replaced by its columns
    const found = checks.filter(
        (check) => check.perColumn && counts.get(check)! > 0
    );
    for (const [check, count] of scanCounts(
        db,
        found.flatMap((check) => check.perColumn!)
    )) {
        counts.set(check, count);
    }
    const reported = checks.flatMap((check) =>
        found.includes(check) ? check.perColumn! : [check]
    );
    const findings: Finding[] = [];
    for (const check of reported) {
        const { code, table, column } = check;
        const row = check.scan
            ? { n: counts.get(check)!, other: 0 }
            : (db.prepare(check.sql).get(...bindings(check.params)) as {
                  n: number;
                  other?: number;
              });
        const name = column === undefined ? table : `${table}.${column}`;
        const extra = column === undefined ? {} : { column };
        if (row.n > 0 && check.warning) {
            findings.push(
                finding(
                    code,
                    "warning",
                    table,
                    `${name}: ${row.n} rows may be too long for an index of the target (about ${INDEX_ROW_BYTES} bytes): the copy would end with 54000`,
                    { ...extra, count: row.n }
                )
            );
        } else if (row.n > 0) {
            const problem =
                code === "DUPLICATE_KEY" ||
                code === "ORPHAN" ||
                code === "SOURCE_FOREIGN_KEY"
                    ? `${row.n} ${PROBLEMS[code]}`
                    : `${PROBLEMS[code]} in ${row.n} rows`;
            findings.push(
                finding(
                    code,
                    "error",
                    table,
                    `${name}: ${problem} (--drop-rows ${table}:${code})`,
                    { ...extra, count: row.n }
                )
            );
        }
        if (row.other) {
            findings.push(
                finding(
                    code,
                    "warning",
                    table,
                    `${name}: ${row.other} ${PROBLEMS[code]}, on columns that are not copied`,
                    { ...extra, count: row.other }
                )
            );
        }
    }
    return findings;
}

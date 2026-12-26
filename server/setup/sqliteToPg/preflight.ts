// Checks before a row is written: both schemas, the source version, and what
// the copy would leave behind. Messages name tables, columns and counts, never
// a value from a data row.
import type { Database } from "better-sqlite3";
import semver from "semver";
import { checkOptionNames } from "./optionNames";
import { topologicalOrder } from "./order";
import {
    columnKey,
    type Catalog,
    type ColumnKind,
    type ColumnMeta,
    type Dialect,
    type ForeignKeyMeta,
    type TableMeta,
    type UniqueMeta
} from "./types";

export type Finding = {
    code: string;
    severity: "error" | "warning";
    // empty when the finding is about a whole file or database
    table: string;
    column?: string;
    count?: number;
    message: string;
};

export type TableCopyPlan = {
    table: string;
    columns: {
        name: string;
        kind: ColumnKind;
        notNull: boolean;
        maxLength?: number;
    }[];
    primaryKey: string[];
    // from the Drizzle catalog: predicates are SQLite text, table-qualified
    uniques: UniqueMeta[];
    foreignKeys: ForeignKeyMeta[];
    // indexes of the target whose row a long text can overflow
    indexes?: string[][];
};

export const JOURNAL = "versionMigrations";

// Never compared and never copied.
export function isIgnored(table: string): boolean {
    return (
        table === JOURNAL ||
        table === "sqlite_sequence" ||
        table === "__drizzle_migrations" ||
        table.startsWith("sqlite_stat")
    );
}

export function finding(
    code: string,
    severity: Finding["severity"],
    table: string,
    message: string,
    extra: Pick<Finding, "column" | "count"> = {}
): Finding {
    return { code, severity, table, ...extra, message };
}

const DATABASE_TYPES: Record<Dialect, Record<string, string>> = {
    pg: {
        PgVarchar: "character varying",
        PgText: "text",
        PgInteger: "integer",
        PgSerial: "integer",
        PgBigInt53: "bigint",
        PgBigSerial53: "bigint",
        PgBoolean: "boolean",
        PgReal: "real"
    },
    sqlite: {
        SQLiteText: "text",
        SQLiteInteger: "integer",
        SQLiteBoolean: "integer",
        SQLiteReal: "real"
    }
};

// The type affinity rules of SQLite, applied to a declared column type.
function affinity(declared: string): string {
    const type = declared.toLowerCase();
    if (type.includes("int")) {
        return "integer";
    }
    if (/char|clob|text/.test(type)) {
        return "text";
    }
    if (type === "" || type.includes("blob")) {
        return "blob";
    }
    return /real|floa|doub/.test(type) ? "real" : "numeric";
}

function typeName(type: string, maxLength: number | undefined): string {
    return maxLength === undefined ? type : `${type}(${maxLength})`;
}

function checkColumn(
    table: string,
    expected: ColumnMeta,
    live: ColumnMeta,
    dialect: Dialect
): Finding[] {
    const column = expected.name;
    const key = `${table}.${column}`;
    const severity = dialect === "pg" ? "error" : "warning";
    const type = DATABASE_TYPES[dialect][expected.type];
    if (!type) {
        throw new Error(`${key}: no database type for ${expected.type}`);
    }
    const findings: Finding[] = [];
    const wanted = dialect === "pg" ? typeName(type, expected.maxLength) : type;
    const found =
        dialect === "pg"
            ? typeName(live.type, live.maxLength)
            : affinity(live.type);
    if (wanted !== found) {
        findings.push(
            finding(
                "TYPE_MISMATCH",
                severity,
                table,
                `${key} is ${found}, expected ${wanted}`,
                { column }
            )
        );
    }
    if (expected.notNull !== live.notNull) {
        findings.push(
            finding(
                "NOT_NULL_MISMATCH",
                severity,
                table,
                `${key} should ${expected.notNull ? "" : "not "}be NOT NULL`,
                { column }
            )
        );
    }
    return findings;
}

function sameColumns(left: string[], right: string[]): boolean {
    return [...left].sort().join() === [...right].sort().join();
}

function isDotted(name: string): boolean {
    return name.includes(".");
}

// Columns and being partial only: PostgreSQL rewrites the predicate text.
function checkUniques(expected: TableMeta, live: TableMeta): Finding[] {
    const signature = ({ columns, where }: UniqueMeta) =>
        JSON.stringify([[...columns].sort(), where !== undefined]);
    const describe = ({ columns, where }: UniqueMeta) =>
        `${where === undefined ? "" : "partial "}unique (${columns.join(", ")})`;
    const wanted = new Set(expected.uniques.map(signature));
    const found = new Set(live.uniques.map(signature));
    const unexpected = live.uniques
        .filter((unique) => !wanted.has(signature(unique)))
        .map((unique) =>
            finding(
                "UNEXPECTED_UNIQUE",
                "error",
                expected.name,
                `${expected.name} has a ${describe(unique)} that no check covers`
            )
        );
    const missing = expected.uniques
        .filter((unique) => !found.has(signature(unique)))
        .map((unique) =>
            finding(
                "MISSING_UNIQUE",
                "warning",
                expected.name,
                `${expected.name} has no ${describe(unique)}`
            )
        );
    return [...unexpected, ...missing];
}

// Something the schema does not know. The target has to be made freshly by the
// same version, so there it stops the run. An old source may carry leftovers.
function extra(
    code: "EXTRA_TABLE" | "EXTRA_COLUMN",
    dialect: Dialect,
    table: string,
    message: string,
    details?: { column: string }
): Finding {
    return dialect === "pg"
        ? finding(
              code,
              "error",
              table,
              `${message}: the target has to be made freshly by dist/migrations.mjs of the same version`,
              details
          )
        : finding(code, "warning", table, message, details);
}

function checkTable(
    expected: TableMeta,
    live: TableMeta,
    dialect: Dialect
): Finding[] {
    const table = expected.name;
    const findings: Finding[] = [];
    const others = new Map(live.columns.map((entry) => [entry.name, entry]));
    for (const column of expected.columns) {
        const other = others.get(column.name);
        others.delete(column.name);
        if (other) {
            findings.push(...checkColumn(table, column, other, dialect));
        } else {
            findings.push(
                finding(
                    "MISSING_COLUMN",
                    "error",
                    table,
                    `column ${table}.${column.name} is missing`,
                    { column: column.name }
                )
            );
        }
    }
    for (const column of others.keys()) {
        findings.push(
            extra(
                "EXTRA_COLUMN",
                dialect,
                table,
                `column ${table}.${column} is not part of the schema`,
                { column }
            )
        );
    }
    if (!sameColumns(expected.primaryKey, live.primaryKey)) {
        findings.push(
            finding(
                "PRIMARY_KEY_MISMATCH",
                dialect === "pg" ? "error" : "warning",
                table,
                `${table} has the primary key (${live.primaryKey.join(", ")}), expected (${expected.primaryKey.join(", ")})`
            )
        );
    }
    if (dialect === "pg") {
        findings.push(...checkUniques(expected, live));
    }
    return findings;
}

// expected is the Drizzle catalog of the dialect, live the introspected one.
export function checkSchema(
    expected: Catalog,
    live: Catalog,
    dialect: Dialect
): Finding[] {
    const findings: Finding[] = [];
    for (const table of expected.values()) {
        if (isIgnored(table.name)) {
            continue;
        }
        const other = live.get(table.name);
        findings.push(
            ...(other
                ? checkTable(table, other, dialect)
                : [
                      finding(
                          "MISSING_TABLE",
                          "error",
                          table.name,
                          `table ${table.name} is missing`
                      )
                  ])
        );
    }
    for (const name of live.keys()) {
        if (!expected.has(name) && !isIgnored(name)) {
            findings.push(
                extra(
                    "EXTRA_TABLE",
                    dialect,
                    name,
                    `table ${name} is not part of the schema`
                )
            );
        }
    }
    return findings;
}

// An absent count must not pass for zero: that would hide lost data.
function countOf(counts: Map<string, number>, key: string): number {
    const count = counts.get(key);
    if (count === undefined) {
        throw new Error(`no count for ${key}`);
    }
    return count;
}

// A column of the target that the copy cannot fill: the first insert would fail,
// after the target may have been emptied. Looks at the live schemas, so it says
// this even when the schema checks already failed.
export function checkRequiredColumns(
    target: Catalog,
    source: Catalog,
    skipTables: string[]
): Finding[] {
    const findings: Finding[] = [];
    for (const { name: table, columns } of target.values()) {
        const other = source.get(table);
        if (!other || isIgnored(table) || skipTables.includes(table)) {
            continue;
        }
        const names = new Set(other.columns.map(({ name }) => name));
        for (const { name, notNull, hasDefault, autoIncrement } of columns) {
            if (notNull && !hasDefault && !autoIncrement && !names.has(name)) {
                findings.push(
                    finding(
                        "REQUIRED_COLUMN",
                        "error",
                        table,
                        `${table}.${name} is NOT NULL without a default in the target and not in the source`,
                        { column: name }
                    )
                );
            }
        }
    }
    return findings;
}

// The options name a column as table.column, so a dot inside a name would make
// them ambiguous. Pangolin has no such name.
function checkDottedNames(source: Catalog): Finding[] {
    const findings: Finding[] = [];
    for (const { name: table, columns } of source.values()) {
        if (isIgnored(table)) {
            continue;
        }
        if (isDotted(table)) {
            findings.push(
                finding(
                    "DOTTED_NAME",
                    "error",
                    table,
                    `table ${table} has a dot in its name: rename or drop it in a copy of the source`
                )
            );
        }
        for (const column of columns.map(({ name }) => name).filter(isDotted)) {
            findings.push(
                finding(
                    "DOTTED_NAME",
                    "error",
                    table,
                    `column ${column} of ${table} has a dot in its name: rename or drop it in a copy of the source`,
                    { column }
                )
            );
        }
    }
    return findings;
}

export function planCopy(input: {
    pgExpected: Catalog;
    pgLive: Catalog;
    sqliteLive: Catalog;
    kinds: Map<string, ColumnKind>;
    rowCounts: Map<string, number>;
    nonNullCounts: Map<string, number>;
    skipTables: string[];
    acceptLoss: string[];
}): { plans: TableCopyPlan[]; findings: Finding[] } {
    const { pgLive, sqliteLive, kinds, nonNullCounts } = input;
    const skipped = new Set(input.skipTables);
    const accepted = new Set(input.acceptLoss);
    const findings: Finding[] = [];

    // A table or column that only the source has.
    function leftBehind(count: number, table: string, column?: string) {
        const name = column === undefined ? table : `${table}.${column}`;
        const extra = column === undefined ? {} : { column };
        if (count === 0) {
            const kind = column === undefined ? "TABLE" : "COLUMN";
            findings.push(
                finding(
                    `SOURCE_ONLY_${kind}`,
                    "warning",
                    table,
                    `${name} is only in the source and empty, not copied`,
                    extra
                )
            );
            return;
        }
        // strict: a table name does not accept the columns of that table. A
        // name with a dot could be read either way, so it is never accepted.
        const dotted = isDotted(table) || isDotted(column ?? "");
        const isAccepted = !dotted && accepted.has(name);
        findings.push(
            finding(
                "DATA_LOSS",
                isAccepted ? "warning" : "error",
                table,
                `${name} is only in the source and holds ${count} values that are not copied` +
                    (isAccepted || dotted ? "" : ` (--accept-loss ${name})`),
                { ...extra, count }
            )
        );
    }

    for (const source of sqliteLive.values()) {
        const table = source.name;
        if (isIgnored(table)) {
            continue;
        }
        if (skipped.has(table)) {
            const count = countOf(input.rowCounts, table);
            findings.push(
                finding(
                    "SKIPPED_LOG",
                    "warning",
                    table,
                    `${table} is skipped, ${count} rows are not copied`,
                    { count }
                )
            );
            continue;
        }
        const target = pgLive.get(table);
        if (!target) {
            leftBehind(countOf(input.rowCounts, table), table);
            continue;
        }
        const names = new Set(target.columns.map((column) => column.name));
        for (const { name } of source.columns) {
            if (!names.has(name)) {
                const count = countOf(nonNullCounts, columnKey(table, name));
                leftBehind(count, table, name);
            }
        }
    }

    findings.push(
        ...checkDottedNames(sqliteLive),
        ...checkOptionNames(
            [...sqliteLive.values()].filter((table) => !isIgnored(table.name)),
            pgLive,
            input.skipTables,
            input.acceptLoss
        )
    );

    const plans: TableCopyPlan[] = [];
    for (const table of topologicalOrder(pgLive)) {
        const source = sqliteLive.get(table);
        if (!source || isIgnored(table) || skipped.has(table)) {
            continue;
        }
        const target = pgLive.get(table)!;
        const inSource = new Set(source.columns.map((column) => column.name));
        const columns = target.columns
            .filter((column) => inSource.has(column.name))
            .map(({ name, notNull, maxLength }) => {
                const kind = kinds.get(columnKey(table, name));
                if (!kind) {
                    throw new Error(`no column kind for ${table}.${name}`);
                }
                return {
                    name,
                    kind,
                    notNull,
                    ...(maxLength !== undefined && { maxLength })
                };
            });
        const copied = new Set(columns.map((column) => column.name));
        const isCopied = (names: string[]) =>
            names.every((name) => copied.has(name));
        const uniques = input.pgExpected.get(table)?.uniques ?? [];
        const foreignKeys = target.foreignKeys.filter((key) =>
            isCopied(key.columns)
        );
        for (const key of foreignKeys) {
            if (!skipped.has(key.refTable)) {
                continue;
            }
            // at most this many rows have the whole key set
            const bound = key.columns.length > 1 ? "up to " : "";
            const count = Math.min(
                ...key.columns.map((name) =>
                    countOf(nonNullCounts, columnKey(table, name))
                )
            );
            if (count > 0) {
                const column = key.columns.join(", ");
                findings.push(
                    finding(
                        "SKIPPED_PARENT",
                        "error",
                        table,
                        `${table}.${column} references the skipped table ${key.refTable} in ${bound}${count} rows`,
                        { column, count }
                    )
                );
            }
        }
        const indexes = new Map(
            (target.indexes ?? [])
                .filter(
                    (names) =>
                        isCopied(names) &&
                        names.some(
                            (name) =>
                                kinds.get(columnKey(table, name)) === "text"
                        )
                )
                .map((names) => [JSON.stringify(names), names])
        );
        plans.push({
            table,
            columns,
            primaryKey: target.primaryKey,
            uniques: uniques.filter((unique) => isCopied(unique.columns)),
            foreignKeys,
            ...(indexes.size > 0 && { indexes: [...indexes.values()] })
        });
    }
    return { plans, findings };
}

// The source has to come from the version of the tool. The copy stamps nothing:
// the target keeps its own journal, so the scripts between the two versions
// would never run on the copied rows.
//
// The newest script of server/setup/scriptsSqlite; a test keeps it in step.
export const LAST_SCRIPT_VERSION = "1.29.0";

export function checkSourceVersion(
    db: Database,
    appVersion: string
): Finding[] {
    const rows = db.prepare(`SELECT version FROM "${JOURNAL}"`).all() as {
        version: string;
    }[];
    const journalFinding = (code: string, message: string) => [
        finding(code, "error", JOURNAL, message)
    ];
    const newer = rows.some(
        ({ version }) =>
            !semver.valid(version) || semver.gt(version, appVersion)
    );
    if (newer) {
        return journalFinding(
            "SOURCE_NEWER",
            `the source was migrated by a version newer than ${appVersion}: use the images of that version`
        );
    }
    // coerce drops "-rc.1": Pangolin counts a release candidate as its release
    const migrated = rows.some(({ version }) =>
        semver.gte(semver.coerce(version)!, LAST_SCRIPT_VERSION)
    );
    if (migrated) {
        return [];
    }
    return journalFinding(
        "SOURCE_OLDER",
        `the source was not migrated up to ${LAST_SCRIPT_VERSION}: start the current Pangolin once on SQLite first`
    );
}

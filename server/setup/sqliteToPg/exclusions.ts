// Rows that the operator leaves out with --drop-rows <table>:<CODE>. Nothing is
// repaired and nothing is written to the source: an excluded row is only a
// rowid that later statements filter out.
import type { Database } from "better-sqlite3";
import {
    bindings,
    duplicateGroups,
    keysOf,
    mergeParams,
    rowChecks,
    rowidLists,
    runDataChecks,
    sourceViolations,
    tableChecks,
    whereClause,
    type Excluded,
    type Params,
    type RowidLists
} from "./dataChecks";
import { quoteIdent } from "./introspect";
import { finding, type Finding, type TableCopyPlan } from "./preflight";

// The order in which the rules of one table are applied. A row that is dropped
// for its values or as an orphan must not be the one a duplicate keeps.
const DROP_CODES = [
    "BAD_BOOLEAN",
    "BAD_INT4",
    "BAD_INT8",
    "BAD_REAL",
    "BAD_TEXT",
    "NUL_CHARACTER",
    "INVALID_UTF8",
    "TOO_LONG",
    "NULL_IN_NOT_NULL",
    "ORPHAN",
    "SOURCE_FOREIGN_KEY",
    "DUPLICATE_KEY"
];

export type DropRule = { table: string; code: string };

export function parseDropRule(value: string): DropRule {
    const colon = value.lastIndexOf(":");
    const table = value.slice(0, colon);
    const code = value.slice(colon + 1);
    if (colon < 1 || !DROP_CODES.includes(code)) {
        throw new Error(
            `--drop-rows ${value}: expected <table>:<CODE> with one of ${DROP_CODES.join(", ")}`
        );
    }
    return { table, code };
}

// Walks the rows that share a key with another one in rowid order and keeps a
// row unless a row kept before has one of its keys. So a row that goes because
// of one key does not count for any other key, whatever the order of the keys.
function duplicateRows(
    db: Database,
    plan: TableCopyPlan,
    lists: RowidLists
): bigint[] {
    const groupsOf = new Map<bigint, string[]>();
    keysOf(plan).forEach((key, index) => {
        const { sql, params } = duplicateGroups(plan, key, lists);
        const groups = db
            .prepare(
                `SELECT group_concat(${quoteIdent(plan.table)}._rowid_) AS ids ` +
                    sql
            )
            .all(...bindings(params)) as { ids: string }[];
        groups.forEach(({ ids }, group) => {
            for (const id of ids.split(",").map((text) => BigInt(text))) {
                const seen = groupsOf.get(id) ?? [];
                groupsOf.set(id, [...seen, `${index}:${group}`]);
            }
        });
    });
    const taken = new Set<string>();
    const dropped: bigint[] = [];
    const ordered = [...groupsOf.keys()].sort((left, right) =>
        left < right ? -1 : 1
    );
    for (const id of ordered) {
        const groups = groupsOf.get(id)!;
        if (groups.some((group) => taken.has(group))) {
            dropped.push(id);
        } else {
            groups.forEach((group) => taken.add(group));
        }
    }
    return dropped;
}

// The rows of one code among those of the table that are still left.
function rowsFor(
    db: Database,
    code: string,
    plan: TableCopyPlan,
    plans: TableCopyPlan[],
    excluded: Excluded
): bigint[] {
    const lists = rowidLists(excluded);
    if (code === "DUPLICATE_KEY") {
        return duplicateRows(db, plan, lists);
    }
    let sql: string;
    let params: Params | undefined;
    if (code === "SOURCE_FOREIGN_KEY") {
        const violations = sourceViolations(plan, lists);
        params = violations.params;
        sql =
            `SELECT DISTINCT CAST("_violation".rowid AS TEXT) AS id ` +
            `${violations.from}${whereClause(violations.kept, violations.copied)}`;
    } else {
        const checks = rowChecks(plan, plans, lists, code);
        if (checks.length === 0) {
            return [];
        }
        const table = quoteIdent(plan.table);
        const any = checks
            .map(({ scan }) => `(${scan!.condition})`)
            .join(" OR ");
        params = mergeParams(...checks.map((check) => check.params));
        sql =
            `SELECT CAST(${table}._rowid_ AS TEXT) AS id ` +
            `FROM ${table}${whereClause(checks[0].scan!.kept, `(${any})`)}`;
    }
    const rows = db.prepare(sql).all(...bindings(params)) as { id: string }[];
    return rows.map(({ id }) => BigInt(id));
}

// plans have to be ordered parents first, as planCopy returns them. A rule
// never reaches further than its own table and code: rows that lose their
// parent are reported and need their own rule.
export function resolveExclusions(
    db: Database,
    plans: TableCopyPlan[],
    rules: DropRule[]
): {
    excluded: Map<string, Set<bigint>>;
    dropped: { table: string; code: string; rows: number }[];
    findings: Finding[];
} {
    const excluded: Excluded = new Map();
    // a rule given twice is one rule
    const counts = new Map<DropRule, number>(
        [
            ...new Map(
                rules.map((rule) => [`${rule.table}:${rule.code}`, rule])
            ).values()
        ].map((rule) => [rule, 0])
    );

    // One pass is enough: planCopy orders parents first and fails on a cycle
    // or a self reference, so nothing a table depends on changes after it.
    for (const plan of plans) {
        for (const code of DROP_CODES) {
            const rule = [...counts.keys()].find(
                (entry) => entry.table === plan.table && entry.code === code
            );
            if (!rule) {
                continue;
            }
            const ids = rowsFor(db, code, plan, plans, excluded);
            if (ids.length === 0) {
                continue;
            }
            const rows = excluded.get(plan.table) ?? new Set<bigint>();
            excluded.set(plan.table, rows);
            ids.forEach((id) => rows.add(id));
            counts.set(rule, ids.length);
        }
    }

    const lists = rowidLists(excluded);
    const findings = runDataChecks(
        db,
        plans.flatMap((plan) => tableChecks(plan, plans, lists))
    );
    const dropped: { table: string; code: string; rows: number }[] = [];
    for (const [{ table, code }, rows] of counts) {
        if (!plans.some((plan) => plan.table === table)) {
            findings.push(
                finding(
                    "UNKNOWN_OPTION_NAME",
                    "error",
                    table,
                    `--drop-rows ${table}:${code} names no table that gets copied`
                )
            );
        } else if (rows > 0) {
            dropped.push({ table, code, rows });
        } else {
            findings.push(
                finding(
                    "UNUSED_DROP_RULE",
                    "warning",
                    table,
                    `--drop-rows ${table}:${code} excluded no further row`
                )
            );
        }
    }
    return { excluded, dropped, findings };
}

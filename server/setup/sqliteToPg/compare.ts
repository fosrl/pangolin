import { resolveKind, unmappedPair } from "./typePairs";
import type {
    Catalog,
    Dialect,
    Difference,
    ForeignKeyMeta,
    TableMeta,
    UniqueMeta
} from "./types";

// For a boolean property that exactly one of the two sides has.
function onlyIn(pgHasIt: boolean): string {
    return `only in ${pgHasIt ? "pg" : "sqlite"}`;
}

function sameColumns(left: string[], right: string[]): boolean {
    return [...left].sort().join() === [...right].sort().join();
}

function compareColumns(pg: TableMeta, sqlite: TableMeta): Difference[] {
    const table = pg.name;
    const differences: Difference[] = [];
    const others = new Map(
        sqlite.columns.map((column) => [column.name, column])
    );
    for (const column of pg.columns) {
        const other = others.get(column.name);
        others.delete(column.name);
        if (!other) {
            differences.push({
                kind: "columnOnlyPg",
                table,
                column: column.name
            });
            continue;
        }
        if (column.notNull !== other.notNull) {
            differences.push({
                kind: "notNull",
                table,
                column: column.name,
                detail: onlyIn(column.notNull)
            });
        }
        if (column.autoIncrement !== other.autoIncrement) {
            differences.push({
                kind: "autoIncrement",
                table,
                column: column.name,
                detail: onlyIn(column.autoIncrement)
            });
        }
        if (!resolveKind(column.type, other.type)) {
            differences.push({
                kind: "typePair",
                table,
                column: column.name,
                detail: unmappedPair(column.type, other.type)
            });
        }
    }
    for (const column of others.keys()) {
        differences.push({ kind: "columnOnlySqlite", table, column });
    }
    return differences;
}

function comparePrimaryKeys(pg: TableMeta, sqlite: TableMeta): Difference[] {
    if (sameColumns(pg.primaryKey, sqlite.primaryKey)) {
        return [];
    }
    const list = (table: TableMeta) => `(${table.primaryKey.join(", ")})`;
    return [
        {
            kind: "primaryKey",
            table: pg.name,
            detail: `pg ${list(pg)}, sqlite ${list(sqlite)}`
        }
    ];
}

function missingForeignKeys(
    side: Dialect,
    table: TableMeta,
    other: TableMeta
): Difference[] {
    const signature = (key: ForeignKeyMeta) =>
        JSON.stringify([key.columns, key.refTable, key.refColumns]);
    const known = new Set(other.foreignKeys.map(signature));
    return table.foreignKeys
        .filter((key) => !known.has(signature(key)))
        .map((key) => ({
            kind: side === "pg" ? "foreignKeyOnlyPg" : "foreignKeyOnlySqlite",
            table: table.name,
            column: key.columns.join(", "),
            detail: `references ${key.refTable} (${key.refColumns.join(", ")})`
        }));
}

function missingUniques(
    side: Dialect,
    table: TableMeta,
    other: TableMeta
): Difference[] {
    const signature = ({ columns, where }: UniqueMeta) =>
        JSON.stringify([[...columns].sort(), where]);
    const known = new Set(other.uniques.map(signature));
    // The other side enforces it as its primary key, which is already reported
    // as a difference. A partial unique is never what a primary key says.
    const coveredByPrimaryKey = ({ columns, where }: UniqueMeta) =>
        !where &&
        sameColumns(columns, other.primaryKey) &&
        !sameColumns(table.primaryKey, other.primaryKey);
    return table.uniques
        .filter(
            (unique) =>
                !known.has(signature(unique)) && !coveredByPrimaryKey(unique)
        )
        .map(({ columns, where }) => ({
            kind: side === "pg" ? "uniqueOnlyPg" : "uniqueOnlySqlite",
            table: table.name,
            detail: `(${columns.join(", ")})${where ? ` where ${where}` : ""}`
        }));
}

export function compareCatalogs(pg: Catalog, sqlite: Catalog): Difference[] {
    const differences: Difference[] = [];
    for (const table of pg.values()) {
        const other = sqlite.get(table.name);
        if (!other) {
            differences.push({ kind: "tableOnlyPg", table: table.name });
            continue;
        }
        differences.push(
            ...compareColumns(table, other),
            ...comparePrimaryKeys(table, other),
            ...missingForeignKeys("pg", table, other),
            ...missingForeignKeys("sqlite", other, table),
            ...missingUniques("pg", table, other),
            ...missingUniques("sqlite", other, table)
        );
    }
    for (const name of sqlite.keys()) {
        if (!pg.has(name)) {
            differences.push({ kind: "tableOnlySqlite", table: name });
        }
    }
    return differences;
}

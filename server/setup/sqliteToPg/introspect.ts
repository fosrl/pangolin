// Reads table metadata and row counts from the live databases. Column types are
// the names the database uses, not Drizzle column classes.
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import { columnKey, type Catalog, type TableMeta } from "./types";

export function quoteIdent(name: string): string {
    return `"${name.replaceAll('"', '""')}"`;
}

export function quoteText(value: string): string {
    return `'${value.replaceAll("'", "''")}'`;
}

function emptyTable(name: string): TableMeta {
    return {
        name,
        columns: [],
        primaryKey: [],
        uniques: [],
        foreignKeys: []
    };
}

type SqliteColumn = {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
    pk: number;
    // 1 hidden column of a virtual table, 2 and 3 generated columns
    hidden: number;
};

type SqliteForeignKey = {
    id: number;
    refTable: string;
    column: string;
    refColumn: string | null;
};

// Uniques stay empty: the data checks take them from the Drizzle catalog.
export function introspectSqlite(db: Database): Catalog {
    const tables = db
        .prepare(
            `SELECT name, sql FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`
        )
        .all() as { name: string; sql: string }[];
    const columnsOf = db.prepare(
        `SELECT name, type, "notnull", dflt_value, pk, hidden
         FROM pragma_table_xinfo(?)`
    );
    const foreignKeysOf = db.prepare(
        `SELECT id, "table" AS refTable, "from" AS "column", "to" AS refColumn
         FROM pragma_foreign_key_list(?) ORDER BY id, seq`
    );
    const catalog: Catalog = new Map();
    // foreign keys that name no parent column mean its primary key
    const implicit: { refColumns: string[]; parent: string }[] = [];
    for (const { name, sql } of tables) {
        const table = emptyTable(name);
        // table_info would leave out generated columns, and their data with them
        const columns = (columnsOf.all(name) as SqliteColumn[]).filter(
            (column) => column.hidden !== 1
        );
        table.primaryKey = columns
            .filter((column) => column.pk > 0)
            .sort((left, right) => left.pk - right.pk)
            .map((column) => column.name);
        table.columns = columns.map((column) => ({
            name: column.name,
            type: column.type.toLowerCase(),
            notNull: column.notnull === 1,
            hasDefault: column.dflt_value !== null,
            autoIncrement: column.pk > 0 && /\bautoincrement\b/i.test(sql)
        }));
        const keys = new Map<number, SqliteForeignKey[]>();
        for (const row of foreignKeysOf.all(name) as SqliteForeignKey[]) {
            keys.set(row.id, [...(keys.get(row.id) ?? []), row]);
        }
        for (const rows of keys.values()) {
            const refColumns: string[] = [];
            for (const { refColumn } of rows) {
                if (refColumn !== null) {
                    refColumns.push(refColumn);
                }
            }
            table.foreignKeys.push({
                columns: rows.map((row) => row.column),
                refTable: rows[0].refTable,
                refColumns
            });
            if (refColumns.length === 0) {
                implicit.push({ refColumns, parent: rows[0].refTable });
            }
        }
        catalog.set(name, table);
    }
    // the parent may be read after the child, so these are filled in last
    for (const { refColumns, parent } of implicit) {
        refColumns.push(...(catalog.get(parent)?.primaryKey ?? []));
    }
    return catalog;
}

export async function introspectPg(client: Client): Promise<Catalog> {
    const columns = await client.query(
        `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                c.column_default, c.is_identity, c.character_maximum_length
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
         WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
         ORDER BY c.table_name, c.ordinal_position`
    );
    const catalog: Catalog = new Map();
    for (const row of columns.rows) {
        const table = catalog.get(row.table_name) ?? emptyTable(row.table_name);
        catalog.set(row.table_name, table);
        table.columns.push({
            name: row.column_name,
            type: row.data_type,
            notNull: row.is_nullable === "NO",
            hasDefault: row.column_default !== null,
            autoIncrement:
                row.is_identity === "YES" ||
                String(row.column_default).startsWith("nextval("),
            ...(row.character_maximum_length !== null && {
                maxLength: row.character_maximum_length
            })
        });
    }

    // attname is of type "name", whose arrays node-pg does not parse
    const constraints = await client.query(
        `SELECT t.relname AS table_name, c.contype, r.relname AS ref_table,
            ARRAY(SELECT a.attname::text
                  FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, position)
                  JOIN pg_attribute a
                    ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                  ORDER BY k.position) AS columns,
            ARRAY(SELECT a.attname::text
                  FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, position)
                  JOIN pg_attribute a
                    ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                  ORDER BY k.position) AS ref_columns
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         LEFT JOIN pg_class r ON r.oid = c.confrelid
         WHERE t.relnamespace = 'public'::regnamespace
           AND c.contype IN ('p', 'f')
         ORDER BY t.relname, c.conname`
    );
    for (const row of constraints.rows) {
        const table = catalog.get(row.table_name);
        if (!table) {
            continue;
        }
        if (row.contype === "p") {
            table.primaryKey = row.columns;
        } else {
            table.foreignKeys.push({
                columns: row.columns,
                refTable: row.ref_table,
                refColumns: row.ref_columns
            });
        }
    }

    // Unique constraints are unique indexes too, so pg_index covers both. Only
    // a btree can be unique, and only it limits the length of a value.
    const indexes = await client.query(
        `SELECT t.relname AS table_name,
            ARRAY(SELECT coalesce(a.attname::text, '(expression)')
                  FROM unnest(i.indkey::int2[])
                       WITH ORDINALITY AS k(attnum, position)
                  LEFT JOIN pg_attribute a
                    ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                  WHERE k.position <= i.indnkeyatts
                  ORDER BY k.position) AS columns,
            pg_get_expr(i.indpred, i.indrelid) AS predicate,
            i.indisunique AS is_unique, i.indisprimary AS is_primary
         FROM pg_index i
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_class x ON x.oid = i.indexrelid
         JOIN pg_am m ON m.oid = x.relam
         WHERE t.relnamespace = 'public'::regnamespace
           AND m.amname = 'btree'
         ORDER BY t.relname, x.relname`
    );
    for (const row of indexes.rows) {
        const table = catalog.get(row.table_name);
        if (!table) {
            continue;
        }
        (table.indexes ??= []).push(
            row.columns.filter((name: string) => name !== "(expression)")
        );
        if (row.is_unique && !row.is_primary) {
            table.uniques.push({
                columns: row.columns,
                ...(row.predicate !== null && { where: row.predicate })
            });
        }
    }
    return catalog;
}

export function readSqliteSequences(db: Database): Map<string, bigint> {
    // the table only exists once an AUTOINCREMENT table was created
    const exists = db
        .prepare(`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'`)
        .get();
    if (!exists) {
        return new Map();
    }
    // as text, so that a large value is not rounded on the way
    const rows = db
        .prepare(
            `SELECT name, CAST(seq AS TEXT) AS seq FROM sqlite_sequence
             WHERE seq IS NOT NULL`
        )
        .all() as { name: string; seq: string }[];
    return new Map(rows.map(({ name, seq }) => [name, BigInt(seq)]));
}

// rowCounts is keyed by table, nonNullCounts by columnKey.
// Of a table in rowsOnly only the rows are counted: a skipped log can be large,
// and nothing asks for its columns.
export function readSourceCounts(
    db: Database,
    catalog: Catalog,
    rowsOnly: string[] = []
): {
    rowCounts: Map<string, number>;
    nonNullCounts: Map<string, number>;
} {
    const rowCounts = new Map<string, number>();
    const nonNullCounts = new Map<string, number>();
    for (const table of catalog.values()) {
        const columns = rowsOnly.includes(table.name) ? [] : table.columns;
        const selected = columns.map(
            ({ name }, index) => `count(${quoteIdent(name)}) AS c${index}`
        );
        const row = db
            .prepare(
                `SELECT ${["count(*) AS n", ...selected].join(", ")}
                 FROM ${quoteIdent(table.name)}`
            )
            .get() as Record<string, number>;
        rowCounts.set(table.name, row.n);
        columns.forEach(({ name }, index) => {
            nonNullCounts.set(columnKey(table.name, name), row[`c${index}`]);
        });
    }
    return { rowCounts, nonNullCounts };
}

export async function readTargetCounts(
    client: Client,
    catalog: Catalog
): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const name of catalog.keys()) {
        const result = await client.query(
            `SELECT count(*)::text AS n FROM public.${quoteIdent(name)}`
        );
        counts.set(name, Number(result.rows[0].n));
    }
    return counts;
}

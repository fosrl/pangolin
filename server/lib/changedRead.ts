import { LRUCache } from "lru-cache";
import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db, driver } from "@server/db";

/**
 * Reads that send their result only when it changed.
 *
 * Exit nodes re-read the same large results every few seconds, and on nodes
 * outside the database's network each one crosses a tunnel and is billed as
 * egress. On Postgres the query runs as usual but the database returns a
 * fingerprint of the result, and the result itself only when that differs
 * from the fingerprint of the copy the caller kept. The database is asked
 * every time, so the answer is as fresh as a plain read.
 *
 * SQLite is in-process, so there the query just runs.
 */

/** Whether the database can compare fingerprints for us. */
export const canReadChanges = driver === "pg";

export type Fingerprinted = {
    fingerprint: string;
    /** null when the fingerprint is still the known one */
    text: string | null;
};

/**
 * Run a query that yields one row with one text column, `data`, and return
 * that text unless its fingerprint is `known`. Build the query from the same
 * handle as `dbh`.
 */
export async function readTextIfChanged(
    dbh: typeof db,
    buildQuery: (data: (text: SQL) => { data: SQL.Aliased<string> }) => any,
    known: string | undefined
): Promise<Fingerprinted> {
    const inner = buildQuery((text) => ({
        data: sql<string>`${text}`.as("data")
    })).as("changed_read");
    const [row] = await dbh
        .select({
            fingerprint: sql<string>`md5(${inner.data})`,
            text: sql<
                string | null
            >`case when md5(${inner.data}) = ${known ?? ""} then null else ${inner.data} end`
        })
        .from(inner);
    return row;
}

export type ColumnMap = Record<string, AnyColumn | SQL>;

/** The rows of a select on `columns`, as one JSON array of arrays. */
export function rowsAsJson(columns: ColumnMap, orderBy: SQL): SQL {
    const values = sql.join(Object.values(columns), sql`, `);
    return sql`coalesce(json_agg(json_build_array(${values}) order by ${orderBy})::text, '[]')`;
}

/** Undo rowsAsJson. */
export function rowsFromJson<T>(columns: ColumnMap, json: string): T[] {
    const names = Object.keys(columns);
    return (JSON.parse(json) as unknown[][]).map(
        (values) =>
            Object.fromEntries(
                names.map((name, index) => [name, values[index]])
            ) as T
    );
}

type KeptRows = { fingerprint: string; rows: unknown[] };

// Results kept to compare against, by the caller's key. Evicting one only
// means the next read is sent in full.
const keptRows = new LRUCache<string, KeptRows>({
    max: 5000,
    maxSize: 200_000,
    sizeCalculation: (kept) => kept.rows.length + 1,
    ttl: 30 * 60 * 1000
});

type RowsOf<C extends Record<string, AnyColumn>> = {
    [K in keyof C]:
        C[K]["_"]["data"] | (C[K]["_"]["notNull"] extends true ? never : null);
};

/**
 * A select on `columns` whose rows are only sent when they changed since the
 * last call with the same `key`. `buildQuery` gets the fields to select and
 * must build the same query for the same key. Only for columns whose value
 * is the same in JSON (text, integer, boolean), and not for an outer-joined
 * column that is declared not null. Don't change the returned rows: they
 * are the kept copy.
 */
export async function readRowsIfChanged<C extends Record<string, AnyColumn>>(
    key: string,
    dbh: typeof db,
    columns: C,
    buildQuery: (fields: any) => any,
    orderBy: SQL
): Promise<RowsOf<C>[]> {
    if (!canReadChanges) {
        return buildQuery(columns).orderBy(orderBy);
    }
    const kept = keptRows.get(key);
    const { fingerprint, text } = await readTextIfChanged(
        dbh,
        (data) => buildQuery(data(rowsAsJson(columns, orderBy))),
        kept?.fingerprint
    );
    if (text === null) {
        return kept!.rows as RowsOf<C>[];
    }
    const rows = rowsFromJson<RowsOf<C>>(columns, text);
    keptRows.set(key, { fingerprint, rows });
    return rows;
}

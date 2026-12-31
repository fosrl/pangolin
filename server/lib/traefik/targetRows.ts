import { desc, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db, targets } from "@server/db";
import { canReadChanges, readTextIfChanged } from "@server/lib/changedRead";
import { IncrementalRows, type HashedRow } from "./incrementalRows";

/**
 * The target rows getTraefikConfig builds a node's routes from, by far the
 * largest thing an exit node reads: about 350 bytes for each target it
 * serves, every few seconds. A node asking for its own config keeps the rows
 * and only reads the ones that changed (see incrementalRows.ts); the
 * database is still asked every time, so nothing is served late.
 */

type TargetRowColumns = Record<string, AnyColumn> & {
    targetId: AnyColumn;
    priority: AnyColumn;
};

type RowOf<C extends TargetRowColumns> = {
    [K in keyof C]: C[K]["_"]["data"] | NullIfNullable<C[K]>;
};
type NullIfNullable<C extends AnyColumn> = C["_"]["notNull"] extends true
    ? never
    : null;

type SelectRows = (fields: any, onlyTargets?: SQL) => any;

// By query parameters. A process serves one node, so this stays at one entry.
const readers = new Map<string, IncrementalRows<any>>();

export async function readTargetRows<C extends TargetRowColumns>(
    key: string,
    columns: C,
    /** Must build the same query every time for the same key */
    selectRows: SelectRows,
    keepRows: boolean
): Promise<RowOf<C>[]> {
    if (!keepRows || !canReadChanges) {
        return selectRows(columns).orderBy(
            desc(targets.priority),
            targets.targetId
        );
    }
    let reader = readers.get(key);
    if (!reader) {
        reader = createReader(columns, selectRows);
        readers.set(key, reader);
    }
    return reader.read();
}

export function createReader<C extends TargetRowColumns>(
    columns: C,
    selectRows: SelectRows,
    dbh: typeof db = db
): IncrementalRows<RowOf<C> & HashedRow> {
    const values = sql.join(Object.values(columns), sql`, `);
    const rowHash = sql<string>`left(md5(row(${values})::text), 16)`;
    const entry = sql`${targets.targetId} || ':' || ${rowHash}`;

    return new IncrementalRows<RowOf<C> & HashedRow>(
        (known) =>
            readTextIfChanged(
                dbh,
                (data) =>
                    selectRows(
                        data(
                            sql`coalesce(string_agg(${entry}, ',' order by ${targets.targetId}, ${rowHash}), '')`
                        )
                    ),
                known
            ),
        (targetIds) =>
            selectRows(
                { ...columns, rowHash },
                targetIds ? inArray(targets.targetId, targetIds) : undefined
            )
    );
}

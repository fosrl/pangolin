import { sql, type SQL } from "drizzle-orm";

/**
 * Deletes rows matching `where` in bounded batches instead of one
 * unbounded DELETE.
 *
 * On SQLite, `logsDb` shares the main better-sqlite3 connection, which
 * executes synchronously on Node's single-threaded event loop: a single
 * DELETE over hundreds of thousands of expired audit rows stalls the
 * process for seconds (Traefik config polls time out, newt WebSocket
 * pings drop). Batching by primary key + yielding between batches keeps
 * each statement's event-loop block small. On Postgres the batches are
 * just a few extra round trips with identical final state.
 *
 * `table`/`idColumn`/`where` are built by callers from schema objects;
 * the batch key must be the table's numeric primary key column.
 */
export async function deleteInBatches(
    db: {
        delete: (table: any) => {
            where: (condition: any) => Promise<any>;
        };
    },
    table: any,
    idColumn: any,
    where: SQL | undefined,
    batchSize = 500
): Promise<number> {
    if (!where) {
        throw new Error("deleteInBatches requires a where condition");
    }
    let total = 0;
    for (;;) {
        const result: any = await db
            .delete(table)
            .where(
                sql`${
                    idColumn
                } IN (SELECT ${idColumn} FROM ${table} WHERE ${where} LIMIT ${batchSize})`
            );
        const deleted: number =
            result?.changes ?? result?.rowCount ?? batchSize;
        total += deleted;
        if (deleted < batchSize) {
            return total;
        }
        // Yield so timers/sockets (Traefik polls, WS pings) are serviced
        // between batches on the synchronous SQLite driver.
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

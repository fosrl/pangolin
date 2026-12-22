import { db, DB_TYPE } from "@server/db";
import type { Transaction } from "@server/db";

type SqliteClient = {
    exec: (sql: string) => void;
    inTransaction: boolean;
};

/**
 * Runs `fn` inside a transaction on `db`, on either driver.
 *
 * Postgres supports async transaction callbacks, so this delegates to
 * `db.transaction`. The better-sqlite3 driver does not: it commits as soon
 * as an async callback returns its promise, so every query after the first
 * `await` runs outside the transaction and is not rolled back on error
 * (see #4362). On SQLite this wraps the awaited callback in an explicit
 * BEGIN IMMEDIATE / COMMIT / ROLLBACK instead.
 */
export async function runInTransaction<T>(
    fn: (trx: Transaction) => Promise<T>
): Promise<T> {
    if (DB_TYPE === "pg") {
        return (
            db as unknown as {
                transaction: (
                    cb: (trx: Transaction) => Promise<T>
                ) => Promise<T>;
            }
        ).transaction(fn);
    }

    const client = (db as unknown as { $client: SqliteClient }).$client;
    const trx = db as unknown as Transaction;

    // Already inside a transaction (e.g. a caller-managed one): join it
    // rather than failing with "cannot start a transaction within a
    // transaction".
    if (client.inTransaction) {
        return fn(trx);
    }

    client.exec("BEGIN IMMEDIATE");
    try {
        const result = await fn(trx);
        client.exec("COMMIT");
        return result;
    } catch (err) {
        if (client.inTransaction) {
            client.exec("ROLLBACK");
        }
        throw err;
    }
}

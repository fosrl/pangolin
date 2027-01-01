import { db, DB_TYPE } from "@server/db";
import type { Transaction } from "@server/db";

type Thenable<T = unknown> = PromiseLike<T>;

function isThenable(value: unknown): value is Thenable {
    return (
        value !== null &&
        (typeof value === "object" || typeof value === "function") &&
        typeof (value as Thenable).then === "function"
    );
}

/**
 * Runs `fn` inside a transaction on `db`, on either driver.
 *
 * Postgres supports async transaction callbacks, so this delegates to
 * `db.transaction`. With better-sqlite3, the single shared connection holds
 * BEGIN for the duration of the callback: an async callback yields to the
 * event loop mid-transaction, so writes from unrelated requests join the
 * transaction and are lost if it rolls back (see #4362 and #4375). SQLite
 * therefore requires a synchronous callback and rejects any thenable result.
 */
export function runInTransaction<T>(
    fn: (trx: Transaction) => T | Promise<T>
): T | Promise<T> {
    if (DB_TYPE === "pg") {
        return (
            db as unknown as {
                transaction: (
                    cb: (trx: Transaction) => Promise<T>
                ) => Promise<T>;
            }
        ).transaction(fn as (trx: Transaction) => Promise<T>);
    }

    const client = (db as unknown as { $client: { inTransaction: boolean } })
        .$client;

    const assertSync = <R>(value: R): R => {
        if (isThenable(value)) {
            throw new Error(
                "SQLite transactions must be synchronous: an async callback " +
                    "yields to other requests while BEGIN is held on the " +
                    "shared connection"
            );
        }
        return value;
    };

    // Already inside a transaction (e.g. a caller-managed one): join it
    // rather than failing with "cannot start a transaction within a
    // transaction".
    if (client.inTransaction) {
        return assertSync(fn(db as unknown as Transaction));
    }

    return (
        db as unknown as {
            transaction: <R>(cb: (trx: Transaction) => R) => R;
        }
    ).transaction((trx) => assertSync(fn(trx)));
}

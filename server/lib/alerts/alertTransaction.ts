import { db, Transaction } from "@server/db";
import logger from "@server/logger";

export type AlertTransaction = {
    trx: Transaction;
    afterCommit: (task: () => Promise<void>) => void;
};

/**
 * Run a transaction that changes site, health check or resource status, and
 * hold back everything the alerts do outside it until it has committed.
 *
 * Status history and alert rules use their own database connection, and
 * emails and webhooks can take seconds. Doing that inside the transaction
 * keeps its rows locked meanwhile, and uses up the connection pool once every
 * connection belongs to a transaction waiting for a second one.
 *
 * Nothing held back runs if the transaction rolls back, so it is safe to
 * retry.
 */
export async function alertTransaction<T>(
    run: (tx: AlertTransaction) => Promise<T>
): Promise<T> {
    const tasks: (() => Promise<void>)[] = [];

    const result = await db.transaction((trx) =>
        run({ trx, afterCommit: (task) => tasks.push(task) })
    );

    for (const task of tasks) {
        try {
            await task();
        } catch (error) {
            // The status change is already committed: failing here would make
            // the caller retry it
            logger.error("Error processing alerts after commit", error);
        }
    }

    return result;
}

/** Run after the transaction commits, or right away when there is none. */
export async function runAfterCommit(
    tx: AlertTransaction | undefined,
    task: () => Promise<void>
): Promise<void> {
    if (tx) {
        tx.afterCommit(task);
    } else {
        await task();
    }
}

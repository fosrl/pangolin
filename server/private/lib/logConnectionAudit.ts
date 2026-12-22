/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { logsDb, connectionAuditLog } from "@server/db";
import { deleteInBatches } from "@server/lib/batchedDelete";
import logger from "@server/logger";
import { and, eq, lt } from "drizzle-orm";
import { calculateCutoffTimestamp } from "@server/lib/logRetention";
import {
    capBuffer,
    insertIsolatingBadRows
} from "#private/lib/connectionLogBatch";
import { describeDbError } from "@server/lib/dbRetry";

// ---------------------------------------------------------------------------
// Retry configuration for deadlock handling
// ---------------------------------------------------------------------------

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;

// ---------------------------------------------------------------------------
// Buffer / flush configuration
// ---------------------------------------------------------------------------

/** How often to flush accumulated connection log data to the database. */
const FLUSH_INTERVAL_MS = 30_000; // 30 seconds

/** Maximum number of records to buffer before forcing a flush. */
const MAX_BUFFERED_RECORDS = 500;

/** Maximum number of records to insert in a single database batch. */
const INSERT_BATCH_SIZE = 100;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ConnectionLogRecord {
    sessionId: string;
    siteResourceId: number;
    orgId: string;
    siteId: number;
    clientId: number | null;
    clientEndpoint: string | null;
    userId: string | null;
    sourceAddr: string;
    destAddr: string;
    protocol: string;
    startedAt: number; // epoch seconds
    endedAt: number | null;
    bytesTx: number | null;
    bytesRx: number | null;
}

// ---------------------------------------------------------------------------
// In-memory buffer
// ---------------------------------------------------------------------------

let buffer: ConnectionLogRecord[] = [];

// ---------------------------------------------------------------------------
// Deadlock helpers
// ---------------------------------------------------------------------------

function isDeadlockError(error: any): boolean {
    return (
        error?.code === "40P01" ||
        error?.cause?.code === "40P01" ||
        (error?.message && error.message.includes("deadlock"))
    );
}

async function withDeadlockRetry<T>(
    operation: () => Promise<T>,
    context: string
): Promise<T> {
    let attempt = 0;
    while (true) {
        try {
            return await operation();
        } catch (error: any) {
            if (isDeadlockError(error) && attempt < MAX_RETRIES) {
                attempt++;
                const baseDelay = Math.pow(2, attempt - 1) * BASE_DELAY_MS;
                const jitter = Math.random() * baseDelay;
                const delay = baseDelay + jitter;
                logger.warn(
                    `Deadlock detected in ${context}, retrying attempt ${attempt}/${MAX_RETRIES} after ${delay.toFixed(0)}ms`
                );
                await new Promise((resolve) => setTimeout(resolve, delay));
                continue;
            }
            throw error;
        }
    }
}

// ---------------------------------------------------------------------------
// Flush
// ---------------------------------------------------------------------------

/**
 * Flush all buffered connection log records to the database.
 *
 * Swaps out the buffer before writing so that any records added during the
 * flush are captured in the new buffer rather than being lost. Entries that
 * fail to write because of a transient error are re-queued so they will be
 * retried on the next flush. Entries the database permanently rejects are
 * dropped so they can't block the rest of the buffer.
 *
 * This function is exported so that the application's graceful-shutdown
 * cleanup handler can call it before the process exits.
 */
export async function flushConnectionLogToDb(): Promise<void> {
    if (buffer.length === 0) {
        return;
    }

    // Atomically swap out the buffer so new data keeps flowing in
    const snapshot = buffer;
    buffer = [];

    logger.debug(
        `Flushing ${snapshot.length} connection log record(s) to the database`
    );

    for (let i = 0; i < snapshot.length; i += INSERT_BATCH_SIZE) {
        const batch = snapshot.slice(i, i + INSERT_BATCH_SIZE);

        // A row that Postgres will never accept (for example a foreign key to
        // a site resource deleted after the record was buffered) must not
        // block the rest of the batch, so bad rows are split out and dropped.
        const { rejected, retry, transientError } =
            await insertIsolatingBadRows(batch, (rows) =>
                withDeadlockRetry(async () => {
                    await logsDb.insert(connectionAuditLog).values(rows);
                }, `flush connection log batch (${rows.length} records)`)
            );

        if (rejected.length > 0) {
            logger.warn(
                `Dropped ${rejected.length} connection log record(s) rejected by the database ` +
                    `(siteResourceIds: ${[...new Set(rejected.map((r) => r.siteResourceId))].join(", ")})`
            );
        }

        if (retry.length > 0) {
            logger.error(
                `Failed to flush ${retry.length} connection log record(s), will retry: ${describeDbError(transientError)}`,
                transientError
            );

            // Re-queue only the rows that were not written, followed by the
            // rest of this snapshot, ahead of anything added during the flush.
            const remaining = snapshot.slice(i + INSERT_BATCH_SIZE);
            const capped = capBuffer(
                [...retry, ...remaining, ...buffer],
                MAX_BUFFERED_RECORDS * 5
            );
            buffer = capped.buffer;
            if (capped.dropped > 0) {
                logger.warn(
                    `Connection log buffer overflow, dropped ${capped.dropped} oldest records`
                );
            }

            // Later batches are in the buffer again and will be picked up on
            // the next flush.
            break;
        }
    }
}

// ---------------------------------------------------------------------------
// Periodic flush timer
// ---------------------------------------------------------------------------

const flushTimer = setInterval(async () => {
    try {
        await flushConnectionLogToDb();
    } catch (error) {
        logger.error(
            "Unexpected error during periodic connection log flush:",
            error
        );
    }
}, FLUSH_INTERVAL_MS);

// Calling unref() means this timer will not keep the Node.js event loop alive
// on its own - the process can still exit normally when there is no other work
// left. The graceful-shutdown path will call flushConnectionLogToDb() explicitly
// before process.exit(), so no data is lost.
flushTimer.unref();

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

export async function cleanUpOldLogs(
    orgId: string,
    retentionDays: number
): Promise<void> {
    const cutoffTimestamp = calculateCutoffTimestamp(retentionDays);

    try {
        await deleteInBatches(
            logsDb,
            connectionAuditLog,
            connectionAuditLog.id,
            and(
                lt(connectionAuditLog.startedAt, cutoffTimestamp),
                eq(connectionAuditLog.orgId, orgId)
            )
        );
    } catch (error) {
        logger.error("Error cleaning up old connection audit logs:", error);
    }
}

// ---------------------------------------------------------------------------
// Public logging entry-point
// ---------------------------------------------------------------------------

/**
 * Buffer a single connection log record for eventual persistence.
 *
 * Records are written to the database in batches either when the buffer
 * reaches MAX_BUFFERED_RECORDS or when the periodic flush timer fires.
 */
export function logConnectionAudit(record: ConnectionLogRecord): void {
    buffer.push(record);

    if (buffer.length >= MAX_BUFFERED_RECORDS) {
        // Fire and forget - errors are handled inside flushConnectionLogToDb
        flushConnectionLogToDb().catch((error) => {
            logger.error(
                "Unexpected error during size-triggered connection log flush:",
                error
            );
        });
    }
}

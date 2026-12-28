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

/**
 * Drizzle wraps the driver error, so the Postgres SQLSTATE code lives on
 * `error.cause` for query failures.
 */
function getDbErrorCode(error: any): string | undefined {
    const code = error?.cause?.code ?? error?.code;
    return typeof code === "string" ? code : undefined;
}

/**
 * True for errors that will fail again no matter how often the same rows are
 * retried: SQLSTATE class 22 (data exception) and class 23 (integrity
 * constraint violation, e.g. a foreign key to a row that was deleted after the
 * log record was buffered).
 */
export function isPermanentDbError(error: unknown): boolean {
    const code = getDbErrorCode(error);
    return (
        code !== undefined && (code.startsWith("22") || code.startsWith("23"))
    );
}

export type BatchInsertResult<T> = {
    /** Rows Postgres permanently rejected. These should be dropped. */
    rejected: T[];
    /** Rows not written because of a transient error. These should be retried. */
    retry: T[];
    /** The last transient error, if any. */
    transientError?: unknown;
};

/**
 * Insert `rows` with one multi-row statement. If that fails with a permanent
 * error, split the rows in half and try each half so that a single bad row
 * can't block the good rows around it. A transient error stops the recursion
 * for that segment and hands its rows back for a later retry, so rows that were
 * already written are never reported as needing a retry.
 */
export async function insertIsolatingBadRows<T>(
    rows: T[],
    insert: (rows: T[]) => Promise<void>
): Promise<BatchInsertResult<T>> {
    const result: BatchInsertResult<T> = { rejected: [], retry: [] };
    if (rows.length === 0) {
        return result;
    }

    try {
        await insert(rows);
        return result;
    } catch (error) {
        if (!isPermanentDbError(error)) {
            return { rejected: [], retry: rows, transientError: error };
        }
        if (rows.length === 1) {
            return { rejected: rows, retry: [], transientError: undefined };
        }
    }

    const mid = Math.ceil(rows.length / 2);
    for (const half of [rows.slice(0, mid), rows.slice(mid)]) {
        const sub = await insertIsolatingBadRows(half, insert);
        result.rejected.push(...sub.rejected);
        result.retry.push(...sub.retry);
        result.transientError = sub.transientError ?? result.transientError;
    }
    return result;
}

/**
 * Trim a buffer ordered oldest to newest down to `limit`, keeping the newest.
 */
export function capBuffer<T>(
    buffer: T[],
    limit: number
): { buffer: T[]; dropped: number } {
    if (buffer.length <= limit) {
        return { buffer, dropped: 0 };
    }
    return {
        buffer: buffer.slice(buffer.length - limit),
        dropped: buffer.length - limit
    };
}

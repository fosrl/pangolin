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

import {
    db,
    logsDb,
    eventStreamingDestinations,
    eventStreamingCursors,
    requestAuditLog,
    actionAuditLog,
    accessAuditLog,
    connectionAuditLog,
    aiSessionLog,
    dnsQueryLog,
    dnsQueryLogLists,
    dnsBlockLists,
    sshSessionLog,
    sshCommandLog,
    users,
    clients
} from "@server/db";
import logger from "@server/logger";
import {
    and,
    eq,
    getTableColumns,
    gt,
    inArray,
    isNotNull,
    lte,
    max,
    or
} from "drizzle-orm";
import { decrypt } from "@server/lib/crypto";
import { decompressText } from "@server/lib/textCompression";
import config from "@server/lib/config";
import {
    CursorPosition,
    LogType,
    LOG_TYPES,
    LogEvent,
    DestinationFailureState,
    HttpConfig,
    S3Config
} from "./types";
import {
    LogDestinationProvider,
    PartialDeliveryError
} from "./providers/LogDestinationProvider";
import { HttpLogDestination } from "./providers/HttpLogDestination";
import { S3LogDestination } from "./providers/S3LogDestination";
import type { EventStreamingDestination } from "@server/db";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * How often (ms) the manager polls all destinations for new log records.
 * Destinations that were behind (full batch returned) will be re-polled
 * immediately without waiting for this interval.
 */
const POLL_INTERVAL_MS = 30_000;

/**
 * Maximum number of log records fetched from the DB in a single query.
 * This also controls the maximum size of one HTTP POST body.
 */
const BATCH_SIZE = 250;

/**
 * Minimum delay (ms) between consecutive HTTP requests to the same destination
 * during a catch-up run.  Prevents bursting thousands of requests back-to-back
 * when a destination has fallen behind.
 */
const INTER_BATCH_DELAY_MS = 100;

/**
 * Maximum number of consecutive back-to-back batches to process for a single
 * destination per poll cycle.  After this limit the destination will wait for
 * the next scheduled poll before continuing, giving other destinations a turn.
 */
const MAX_CATCHUP_BATCHES = 20;

/**
 * Back-off schedule (ms) indexed by consecutive failure count.
 * After the last entry the max value is re-used.
 */
const BACKOFF_SCHEDULE_MS = [
    60_000, // 1 min   (failure 1)
    2 * 60_000, // 2 min   (failure 2)
    5 * 60_000, // 5 min   (failure 3)
    10 * 60_000, // 10 min  (failure 4)
    30 * 60_000 // 30 min  (failure 5+)
];

/**
 * If a destination has been continuously unreachable for this long, its
 * cursors are advanced to the current max row id and the backlog is silently
 * discarded.  This prevents unbounded queue growth when a webhook endpoint is
 * down for an extended period.  A prominent warning is logged so operators are
 * aware logs were dropped.
 *
 * Default: 24 hours.
 */
const MAX_BACKLOG_DURATION_MS = 24 * 60 * 60_000;

/**
 * Ended SSH sessions are only streamed once their endedLoggedAt is at least
 * this old, so a session whose end was being written while a batch was read
 * (with an endedLoggedAt at or below the cursor) is not skipped.
 */
const SSH_SESSION_SETTLE_SECONDS = 60;

type LogRow = Record<string, unknown> & { id: number };

/**
 * A destination did not accept events. Endpoints, credentials and bucket
 * settings belong to the customer, so this is expected day to day and is not
 * logged as an error: the message is saved on the destination (lastError)
 * for the customer to see instead.
 */
class DeliveryError extends Error {
    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause), {
            cause
        });
        this.name = "DeliveryError";
    }
}

/** Saved on the destination for failures that are ours, not the customer's */
const INTERNAL_ERROR_MESSAGE = "Internal error while streaming logs";

// ---------------------------------------------------------------------------
// LogStreamingManager
// ---------------------------------------------------------------------------

/**
 * Orchestrates periodic polling of the log tables and forwards new records to
 * every enabled event-streaming destination.
 *
 * ### Design
 * - **Interval-based**: a timer fires every `POLL_INTERVAL_MS`.  On each tick
 *   every enabled destination is processed in sequence.
 * - **Cursor-based**: the last successfully forwarded row `id` is persisted in
 *   the `eventStreamingCursors` table so state survives restarts.
 * - **Catch-up**: if a full batch is returned the destination is immediately
 *   re-queried (up to `MAX_CATCHUP_BATCHES` times) before yielding.
 * - **Smoothing**: `INTER_BATCH_DELAY_MS` is inserted between consecutive
 *   catch-up batches to avoid hammering the remote endpoint.
 * - **Back-off**: consecutive send failures trigger exponential back-off
 *   (tracked in-memory per destination).  Successful sends reset the counter.
 * - **Backlog abandonment**: if a destination remains unreachable for longer
 *   than `MAX_BACKLOG_DURATION_MS`, all cursors for that destination are
 *   advanced to the current max id so the backlog is discarded and streaming
 *   resumes from the present moment on recovery.
 */
export class LogStreamingManager {
    private pollTimer: ReturnType<typeof setTimeout> | null = null;
    private isRunning = false;
    private isPolling = false;

    /** In-memory back-off state keyed by destinationId. */
    private readonly failures = new Map<number, DestinationFailureState>();

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    start(): void {
        if (this.isRunning) return;
        this.isRunning = true;
        logger.debug("LogStreamingManager: started");
        this.schedulePoll(POLL_INTERVAL_MS);
    }

    // -------------------------------------------------------------------------
    // Cursor initialisation (call this when a destination is first created)
    // -------------------------------------------------------------------------

    /**
     * Eagerly seed cursors for every log type at the **current** max row id of
     * each table, scoped to the destination's org.
     *
     * Call this immediately after inserting a new row into
     * `eventStreamingDestinations` so the destination only receives events
     * that were written *after* it was created.  If a cursor row already exists
     * (e.g. the method is called twice) it is left untouched.
     *
     * The manager also has a lazy fallback inside `getOrCreateCursor` for
     * destinations that existed before this method was introduced.
     */
    async initializeCursorsForDestination(
        destinationId: number,
        orgId: string
    ): Promise<void> {
        for (const logType of LOG_TYPES) {
            const position = await this.getCurrentPosition(logType, orgId);
            try {
                await db
                    .insert(eventStreamingCursors)
                    .values({
                        destinationId,
                        logType,
                        lastSentId: position.id,
                        lastSentTimestamp: position.timestamp,
                        lastSentAt: null
                    })
                    .onConflictDoNothing();
            } catch (err) {
                logger.warn(
                    `LogStreamingManager: could not initialise cursor for ` +
                        `destination ${destinationId} logType="${logType}"`,
                    err
                );
            }
        }

        logger.debug(
            `LogStreamingManager: cursors initialised for destination ${destinationId} ` +
                `(org=${orgId})`
        );
    }

    async shutdown(): Promise<void> {
        this.isRunning = false;
        if (this.pollTimer !== null) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
        // Wait for any in-progress poll to finish before returning so that
        // callers (graceful-shutdown handlers) can safely exit afterward.
        const deadline = Date.now() + 15_000;
        while (this.isPolling && Date.now() < deadline) {
            await sleep(100);
        }
        logger.info("LogStreamingManager: stopped");
    }

    // -------------------------------------------------------------------------
    // Scheduling
    // -------------------------------------------------------------------------

    private schedulePoll(delayMs: number): void {
        this.pollTimer = setTimeout(() => {
            this.pollTimer = null;
            this.runPoll()
                .catch((err) =>
                    logger.error(
                        "LogStreamingManager: unexpected poll error",
                        err
                    )
                )
                .finally(() => {
                    if (this.isRunning) {
                        this.schedulePoll(POLL_INTERVAL_MS);
                    }
                });
        }, delayMs);

        // Do not keep the event loop alive just for the poll timer – the
        // graceful-shutdown path calls shutdown() explicitly.
        this.pollTimer.unref?.();
    }

    // -------------------------------------------------------------------------
    // Poll cycle
    // -------------------------------------------------------------------------

    private async runPoll(): Promise<void> {
        if (this.isPolling) return; // previous poll still running – skip
        this.isPolling = true;

        try {
            const destinations = await this.loadEnabledDestinations();
            if (destinations.length === 0) return;

            for (const dest of destinations) {
                if (!this.isRunning) break;
                await this.processDestination(dest).catch((err) => {
                    // Individual destination errors must never abort the whole cycle
                    logger.error(
                        `LogStreamingManager: unhandled error for destination ${dest.destinationId}`,
                        err
                    );
                });
            }
        } finally {
            this.isPolling = false;
        }
    }

    // -------------------------------------------------------------------------
    // Per-destination processing
    // -------------------------------------------------------------------------

    private async processDestination(
        dest: EventStreamingDestination
    ): Promise<void> {
        const failState = this.failures.get(dest.destinationId);

        // Check whether this destination has been unreachable long enough that
        // we should give up on the accumulated backlog.
        if (failState) {
            const failingForMs = Date.now() - failState.firstFailedAt;
            if (failingForMs >= MAX_BACKLOG_DURATION_MS) {
                await this.abandonBacklog(dest, failState);
                this.failures.delete(dest.destinationId);
                // Cursors now point to the current head – retry on next poll.
                return;
            }
        }

        // Check regular exponential back-off window
        if (failState && Date.now() < failState.nextRetryAt) {
            logger.debug(
                `LogStreamingManager: destination ${dest.destinationId} in back-off, skipping`
            );
            return;
        }

        // Decrypt and parse config – skip destination if either step fails
        let configFromDb: unknown;
        try {
            const decryptedConfig = decrypt(
                dest.config,
                config.getRawConfig().server.secret!
            );
            configFromDb = JSON.parse(decryptedConfig);
        } catch (err) {
            logger.error(
                `LogStreamingManager: destination ${dest.destinationId} has invalid or undecryptable config`,
                err
            );
            return;
        }

        const provider = this.createProvider(dest.type, configFromDb);
        if (!provider) {
            logger.warn(
                `LogStreamingManager: unsupported destination type "${dest.type}" ` +
                    `for destination ${dest.destinationId} – skipping`
            );
            return;
        }

        const enabledTypes: LogType[] = [];
        if (dest.sendRequestLogs) enabledTypes.push("request");
        if (dest.sendActionLogs) enabledTypes.push("action");
        if (dest.sendAccessLogs) enabledTypes.push("access");
        if (dest.sendConnectionLogs) enabledTypes.push("connection");
        if (dest.sendAISessionLogs) enabledTypes.push("aiSession");
        if (dest.sendDnsLogs) enabledTypes.push("dns");
        if (dest.sendSshLogs) enabledTypes.push("sshSession", "sshCommand");

        if (enabledTypes.length === 0) return;

        let anyFailure = false;
        let firstError: string | null = null;
        const progress = { advanced: false };

        for (const logType of enabledTypes) {
            if (!this.isRunning) break;
            try {
                await this.processLogType(dest, provider, logType, progress);
            } catch (err) {
                anyFailure = true;
                if (err instanceof DeliveryError) {
                    firstError ??= err.message;
                    logger.debug(
                        `LogStreamingManager: could not deliver "${logType}" logs ` +
                            `to destination ${dest.destinationId}: ${err.message}`
                    );
                } else {
                    // Don't show customers internal error details
                    firstError ??= INTERNAL_ERROR_MESSAGE;
                    logger.error(
                        `LogStreamingManager: failed to process "${logType}" logs ` +
                            `for destination ${dest.destinationId}`,
                        err
                    );
                }
            }
        }

        if (anyFailure) {
            // If events were still delivered this cycle (e.g. the endpoint
            // rate-limited part-way through a backlog), the destination is
            // reachable: restart back-off from the first step instead of
            // escalating, so draining the backlog does not slow to the
            // longest delay or hit MAX_BACKLOG_DURATION_MS and get dropped.
            if (progress.advanced) {
                this.failures.delete(dest.destinationId);
            }
            this.recordFailure(dest.destinationId);
            await this.setDestinationError(
                dest.destinationId,
                firstError ?? "Unknown error"
            );
        } else {
            // Any success resets the failure/back-off state
            if (this.failures.has(dest.destinationId)) {
                this.failures.delete(dest.destinationId);
                logger.debug(
                    `LogStreamingManager: destination ${dest.destinationId} recovered`
                );
            }
            await this.clearDestinationError(dest.destinationId);
        }
    }

    /**
     * Advance every cursor for the destination to the current max row id,
     * effectively discarding the accumulated backlog.  Called when the
     * destination has been unreachable for longer than MAX_BACKLOG_DURATION_MS.
     */
    private async abandonBacklog(
        dest: EventStreamingDestination,
        failState: DestinationFailureState
    ): Promise<void> {
        const failingForHours = (
            (Date.now() - failState.firstFailedAt) /
            3_600_000
        ).toFixed(1);

        let totalDropped = 0;

        for (const logType of LOG_TYPES) {
            try {
                const current = await this.getCurrentPosition(
                    logType,
                    dest.orgId
                );

                // Find out how many rows are being skipped for this type
                const cursor = await db
                    .select({ lastSentId: eventStreamingCursors.lastSentId })
                    .from(eventStreamingCursors)
                    .where(
                        and(
                            eq(
                                eventStreamingCursors.destinationId,
                                dest.destinationId
                            ),
                            eq(eventStreamingCursors.logType, logType)
                        )
                    )
                    .limit(1);

                // Approximate for sshSession, whose rows are not sent in id
                // order.
                const prevId = cursor[0]?.lastSentId ?? current.id;
                totalDropped += Math.max(0, current.id - prevId);

                await this.updateCursor(dest.destinationId, logType, current);
            } catch (err) {
                logger.error(
                    `LogStreamingManager: failed to advance cursor for ` +
                        `destination ${dest.destinationId} logType="${logType}" ` +
                        `during backlog abandonment`,
                    err
                );
            }
        }

        // The customer's endpoint has been down for a day: worth a line, but
        // not a warning about Pangolin
        logger.info(
            `LogStreamingManager: destination ${dest.destinationId} has been ` +
                `unreachable for ${failingForHours}h ` +
                `(${failState.consecutiveFailures} consecutive failures). ` +
                `Discarding backlog of ~${totalDropped} log event(s) and ` +
                `resuming from the current position. ` +
                `Verify the destination URL and credentials.`
        );
    }

    /**
     * Forward all pending log records of a specific type for a destination.
     *
     * Fetches up to `BATCH_SIZE` records at a time.  If the batch is full
     * (indicating more records may exist) it loops immediately, inserting a
     * short delay between consecutive requests to the remote endpoint.
     * The loop is capped at `MAX_CATCHUP_BATCHES` to keep the poll cycle
     * bounded.
     *
     * Sets `progress.advanced` whenever the cursor moves forward, including
     * when the call later throws.
     */
    private async processLogType(
        dest: EventStreamingDestination,
        provider: LogDestinationProvider,
        logType: LogType,
        progress: { advanced: boolean }
    ): Promise<void> {
        // Ensure a cursor row exists (creates one pointing at the current max
        // id so we do not replay historical logs on first run)
        const cursor = await this.getOrCreateCursor(
            dest.destinationId,
            logType,
            dest.orgId
        );

        let lastSent = cursor;
        let batchCount = 0;

        while (batchCount < MAX_CATCHUP_BATCHES) {
            const rows = await this.fetchLogs(
                logType,
                dest.orgId,
                lastSent,
                BATCH_SIZE
            );

            if (rows.length === 0) break;

            const events = rows.map((row) => this.rowToLogEvent(logType, row));

            // Throws on failure – caught by the caller which applies back-off
            try {
                await provider.send(events);
            } catch (err) {
                // Some events got through before the failure: move the cursor
                // past them so the retry does not send them a second time.
                if (
                    err instanceof PartialDeliveryError &&
                    err.deliveredCount > 0
                ) {
                    const delivered = Math.min(err.deliveredCount, rows.length);
                    await this.updateCursor(
                        dest.destinationId,
                        logType,
                        positionOf(logType, rows[delivered - 1])
                    );
                    progress.advanced = true;
                }
                throw new DeliveryError(err);
            }

            lastSent = positionOf(logType, rows[rows.length - 1]);
            await this.updateCursor(dest.destinationId, logType, lastSent);
            progress.advanced = true;

            batchCount++;

            if (rows.length < BATCH_SIZE) {
                // Partial batch means we have caught up
                break;
            }

            // Full batch – there are likely more records; pause briefly before
            // fetching the next batch to smooth out the HTTP request rate
            if (batchCount < MAX_CATCHUP_BATCHES) {
                await sleep(INTER_BATCH_DELAY_MS);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Cursor management
    // -------------------------------------------------------------------------

    private async getOrCreateCursor(
        destinationId: number,
        logType: LogType,
        orgId: string
    ): Promise<CursorPosition> {
        // Try to read an existing cursor
        const existing = await db
            .select({
                lastSentId: eventStreamingCursors.lastSentId,
                lastSentTimestamp: eventStreamingCursors.lastSentTimestamp
            })
            .from(eventStreamingCursors)
            .where(
                and(
                    eq(eventStreamingCursors.destinationId, destinationId),
                    eq(eventStreamingCursors.logType, logType)
                )
            )
            .limit(1);

        if (existing.length > 0) {
            return {
                id: existing[0].lastSentId,
                timestamp: existing[0].lastSentTimestamp
            };
        }

        // No cursor yet – this destination pre-dates the eager initialisation
        // path (initializeCursorsForDestination).  Seed at the current max id
        // so we do not replay historical logs.
        const initial = await this.getCurrentPosition(logType, orgId);

        // Use onConflictDoNothing in case of a rare race between two poll
        // cycles both hitting this branch simultaneously.
        await db
            .insert(eventStreamingCursors)
            .values({
                destinationId,
                logType,
                lastSentId: initial.id,
                lastSentTimestamp: initial.timestamp,
                lastSentAt: null
            })
            .onConflictDoNothing();

        logger.debug(
            `LogStreamingManager: lazily initialised cursor for destination ${destinationId} ` +
                `logType="${logType}" at id=${initial.id} ` +
                `(prefer initializeCursorsForDestination at creation time)`
        );

        return initial;
    }

    private async updateCursor(
        destinationId: number,
        logType: LogType,
        position: CursorPosition
    ): Promise<void> {
        await db
            .update(eventStreamingCursors)
            .set({
                lastSentId: position.id,
                lastSentTimestamp: position.timestamp,
                lastSentAt: Date.now()
            })
            .where(
                and(
                    eq(eventStreamingCursors.destinationId, destinationId),
                    eq(eventStreamingCursors.logType, logType)
                )
            );
    }

    /**
     * Where a destination starts in the given log table for the org: past
     * every row there now. For sshSession that is the latest endedLoggedAt
     * (sessions that end later are sent) together with the max id.
     */
    private async getCurrentPosition(
        logType: LogType,
        orgId: string
    ): Promise<CursorPosition> {
        if (logType === "sshSession") {
            try {
                const [row] = await logsDb
                    .select({
                        maxId: max(sshSessionLog.id),
                        maxEnded: max(sshSessionLog.endedLoggedAt)
                    })
                    .from(sshSessionLog)
                    .where(eq(sshSessionLog.orgId, orgId));
                return {
                    id: row?.maxId ?? 0,
                    timestamp: row?.maxEnded ?? 0
                };
            } catch (err) {
                logger.warn(
                    `LogStreamingManager: could not determine current position for ` +
                        `logType="${logType}", defaulting to 0`,
                    err
                );
                return { id: 0, timestamp: 0 };
            }
        }
        return {
            id: await this.getCurrentMaxId(logType, orgId),
            timestamp: null
        };
    }

    /**
     * Returns the current maximum `id` in the given log table for the org.
     * Returns 0 when the table is empty.
     */
    private async getCurrentMaxId(
        logType: Exclude<LogType, "sshSession">,
        orgId: string
    ): Promise<number> {
        try {
            switch (logType) {
                case "request": {
                    const [row] = await logsDb
                        .select({ maxId: max(requestAuditLog.id) })
                        .from(requestAuditLog)
                        .where(eq(requestAuditLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "action": {
                    const [row] = await logsDb
                        .select({ maxId: max(actionAuditLog.id) })
                        .from(actionAuditLog)
                        .where(eq(actionAuditLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "access": {
                    const [row] = await logsDb
                        .select({ maxId: max(accessAuditLog.id) })
                        .from(accessAuditLog)
                        .where(eq(accessAuditLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "connection": {
                    const [row] = await logsDb
                        .select({ maxId: max(connectionAuditLog.id) })
                        .from(connectionAuditLog)
                        .where(eq(connectionAuditLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "aiSession": {
                    const [row] = await logsDb
                        .select({ maxId: max(aiSessionLog.id) })
                        .from(aiSessionLog)
                        .where(eq(aiSessionLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "dns": {
                    const [row] = await logsDb
                        .select({ maxId: max(dnsQueryLog.id) })
                        .from(dnsQueryLog)
                        .where(eq(dnsQueryLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
                case "sshCommand": {
                    const [row] = await logsDb
                        .select({ maxId: max(sshCommandLog.id) })
                        .from(sshCommandLog)
                        .where(eq(sshCommandLog.orgId, orgId));
                    return row?.maxId ?? 0;
                }
            }
        } catch (err) {
            logger.warn(
                `LogStreamingManager: could not determine current max id for ` +
                    `logType="${logType}", defaulting to 0`,
                err
            );
            return 0;
        }
    }

    // -------------------------------------------------------------------------
    // Log fetching
    // -------------------------------------------------------------------------

    /**
     * Fetch up to `limit` log rows after the cursor, filtered to the given
     * organisation: rows with `id > after.id` in id order, except sshSession
     * (see fetchEndedSshSessions).
     */
    private async fetchLogs(
        logType: LogType,
        orgId: string,
        after: CursorPosition,
        limit: number
    ): Promise<LogRow[]> {
        const afterId = after.id;
        switch (logType) {
            case "request":
                return (await logsDb
                    .select()
                    .from(requestAuditLog)
                    .where(
                        and(
                            eq(requestAuditLog.orgId, orgId),
                            gt(requestAuditLog.id, afterId)
                        )
                    )
                    .orderBy(requestAuditLog.id)
                    .limit(limit)) as Array<
                    Record<string, unknown> & { id: number }
                >;

            case "action":
                return (await logsDb
                    .select()
                    .from(actionAuditLog)
                    .where(
                        and(
                            eq(actionAuditLog.orgId, orgId),
                            gt(actionAuditLog.id, afterId)
                        )
                    )
                    .orderBy(actionAuditLog.id)
                    .limit(limit)) as Array<
                    Record<string, unknown> & { id: number }
                >;

            case "access":
                return (await logsDb
                    .select()
                    .from(accessAuditLog)
                    .where(
                        and(
                            eq(accessAuditLog.orgId, orgId),
                            gt(accessAuditLog.id, afterId)
                        )
                    )
                    .orderBy(accessAuditLog.id)
                    .limit(limit)) as Array<
                    Record<string, unknown> & { id: number }
                >;

            case "connection":
                return (await logsDb
                    .select()
                    .from(connectionAuditLog)
                    .where(
                        and(
                            eq(connectionAuditLog.orgId, orgId),
                            gt(connectionAuditLog.id, afterId)
                        )
                    )
                    .orderBy(connectionAuditLog.id)
                    .limit(limit)) as Array<
                    Record<string, unknown> & { id: number }
                >;

            case "aiSession": {
                const rows = (await logsDb
                    .select()
                    .from(aiSessionLog)
                    .where(
                        and(
                            eq(aiSessionLog.orgId, orgId),
                            gt(aiSessionLog.id, afterId)
                        )
                    )
                    .orderBy(aiSessionLog.id)
                    .limit(limit)) as Array<
                    Record<string, unknown> & { id: number }
                >;

                const compressedFields = [
                    "requestBody",
                    "responseBody",
                    "normalizedRequest",
                    "normalizedResponse"
                ] as const;

                for (const row of rows) {
                    for (const field of compressedFields) {
                        const value = row[field];
                        if (typeof value !== "string") {
                            continue;
                        }
                        try {
                            row[field] = decompressText(value);
                        } catch (error) {
                            logger.error(
                                `Failed to decompress AI session log field ${field}`,
                                { error }
                            );
                        }
                    }
                }

                return rows;
            }

            case "dns":
                return this.fetchDnsLogs(orgId, afterId, limit);

            case "sshCommand":
                return this.fetchSshCommands(orgId, afterId, limit);

            case "sshSession":
                return this.fetchEndedSshSessions(orgId, after, limit);
        }
    }

    /** DNS query rows, with the user's email and device name added. */
    private async fetchDnsLogs(
        orgId: string,
        afterId: number,
        limit: number
    ): Promise<LogRow[]> {
        const rows = (await logsDb
            .select()
            .from(dnsQueryLog)
            .where(
                and(eq(dnsQueryLog.orgId, orgId), gt(dnsQueryLog.id, afterId))
            )
            .orderBy(dnsQueryLog.id)
            .limit(limit)) as LogRow[];
        if (rows.length === 0) return rows;

        // Names live in the main database, which may differ from the logs one.
        const userIds = [
            ...new Set(
                rows
                    .map((r) => r.userId)
                    .filter((id): id is string => typeof id === "string")
            )
        ];
        const clientIds = [
            ...new Set(
                rows
                    .map((r) => r.clientId)
                    .filter((id): id is number => typeof id === "number")
            )
        ];
        const emails = new Map(
            userIds.length
                ? (
                      await db
                          .select({ id: users.userId, email: users.email })
                          .from(users)
                          .where(inArray(users.userId, userIds))
                  ).map((u) => [u.id, u.email])
                : []
        );
        const clientNames = new Map(
            clientIds.length
                ? (
                      await db
                          .select({ id: clients.clientId, name: clients.name })
                          .from(clients)
                          .where(inArray(clients.clientId, clientIds))
                  ).map((c) => [c.id, c.name])
                : []
        );

        for (const row of rows) {
            row.userEmail =
                typeof row.userId === "string"
                    ? (emails.get(row.userId) ?? null)
                    : null;
            row.clientName =
                typeof row.clientId === "number"
                    ? (clientNames.get(row.clientId) ?? null)
                    : null;
        }

        // Lists each domain was on, by name: the category id for built-in
        // categories, the list name for custom lists.
        const tags = await logsDb
            .select({
                id: dnsQueryLogLists.dnsQueryLogId,
                listKey: dnsQueryLogLists.listKey
            })
            .from(dnsQueryLogLists)
            .where(
                inArray(
                    dnsQueryLogLists.dnsQueryLogId,
                    rows.map((r) => r.id as number)
                )
            );
        const customIds = [
            ...new Set(
                tags
                    .filter((t) => t.listKey.startsWith("custom:"))
                    .map((t) => Number(t.listKey.slice("custom:".length)))
                    .filter((id) => Number.isInteger(id))
            )
        ];
        const customNames = new Map(
            customIds.length
                ? (
                      await db
                          .select({
                              id: dnsBlockLists.dnsBlockListId,
                              name: dnsBlockLists.name
                          })
                          .from(dnsBlockLists)
                          .where(
                              inArray(dnsBlockLists.dnsBlockListId, customIds)
                          )
                  ).map((l) => [`custom:${l.id}`, l.name])
                : []
        );
        const listsById = new Map<number, string[]>();
        for (const tag of tags) {
            const name = tag.listKey.startsWith("cat:")
                ? tag.listKey.slice("cat:".length)
                : customNames.get(tag.listKey);
            if (!name) continue; // a custom list deleted since
            const names = listsById.get(tag.id) ?? [];
            names.push(name);
            listsById.set(tag.id, names);
        }
        for (const row of rows) {
            row.lists = listsById.get(row.id as number) ?? [];
        }
        return rows;
    }

    /**
     * SSH command rows, each with the session it ran in, so a command event
     * says who ran it and where without looking up the session.
     */
    private async fetchSshCommands(
        orgId: string,
        afterId: number,
        limit: number
    ): Promise<LogRow[]> {
        return (await logsDb
            .select({
                ...getTableColumns(sshCommandLog),
                sessionId: sshSessionLog.sessionId,
                siteId: sshSessionLog.siteId,
                siteResourceId: sshSessionLog.siteResourceId,
                resourceId: sshSessionLog.resourceId,
                clientId: sshSessionLog.clientId,
                userId: sshSessionLog.userId,
                transport: sshSessionLog.transport,
                username: sshSessionLog.username
            })
            .from(sshCommandLog)
            .leftJoin(
                sshSessionLog,
                eq(sshSessionLog.id, sshCommandLog.sshSessionLogId)
            )
            .where(
                and(
                    eq(sshCommandLog.orgId, orgId),
                    gt(sshCommandLog.id, afterId)
                )
            )
            .orderBy(sshCommandLog.id)
            .limit(limit)) as LogRow[];
    }

    /**
     * SSH sessions that have ended, each sent once. Session rows are updated
     * until the session ends, so they are ordered by when the server recorded
     * the end (endedLoggedAt) and then id, rather than by id alone.
     */
    private async fetchEndedSshSessions(
        orgId: string,
        after: CursorPosition,
        limit: number
    ): Promise<LogRow[]> {
        const afterTs = after.timestamp ?? 0;
        const settled =
            Math.floor(Date.now() / 1000) - SSH_SESSION_SETTLE_SECONDS;
        return (await logsDb
            .select()
            .from(sshSessionLog)
            .where(
                and(
                    eq(sshSessionLog.orgId, orgId),
                    isNotNull(sshSessionLog.endedLoggedAt),
                    lte(sshSessionLog.endedLoggedAt, settled),
                    or(
                        gt(sshSessionLog.endedLoggedAt, afterTs),
                        and(
                            eq(sshSessionLog.endedLoggedAt, afterTs),
                            gt(sshSessionLog.id, after.id)
                        )
                    )
                )
            )
            .orderBy(sshSessionLog.endedLoggedAt, sshSessionLog.id)
            .limit(limit)) as LogRow[];
    }

    // -------------------------------------------------------------------------
    // Row → LogEvent conversion
    // -------------------------------------------------------------------------

    private rowToLogEvent(
        logType: LogType,
        row: Record<string, unknown> & { id: number }
    ): LogEvent {
        // Determine the epoch-seconds timestamp for this row type
        let timestamp: number;
        switch (logType) {
            case "request":
            case "action":
            case "access":
            case "dns":
            case "sshCommand":
                timestamp =
                    typeof row.timestamp === "number" ? row.timestamp : 0;
                break;
            case "connection":
            case "sshSession":
                timestamp =
                    typeof row.startedAt === "number" ? row.startedAt : 0;
                break;
            case "aiSession":
                // createdAt is stored as epoch milliseconds; normalise to
                // epoch seconds to match the other log types.
                timestamp =
                    typeof row.createdAt === "number"
                        ? Math.floor(row.createdAt / 1000)
                        : 0;
                break;
        }

        const orgId = typeof row.orgId === "string" ? row.orgId : "";

        return {
            id: row.id,
            logType,
            orgId,
            timestamp,
            data: row as Record<string, unknown>
        };
    }

    // -------------------------------------------------------------------------
    // Provider factory
    // -------------------------------------------------------------------------

    /**
     * Instantiate the correct LogDestinationProvider for the given destination
     * type string.  Returns `null` for unknown types.
     *
     * To add a new provider:
     *  1. Implement `LogDestinationProvider` in a new file under `providers/`
     *  2. Add a `case` here
     */
    private createProvider(
        type: string,
        config: unknown
    ): LogDestinationProvider | null {
        switch (type) {
            case "http":
                return new HttpLogDestination(config as HttpConfig);
            case "s3":
                return new S3LogDestination(config as S3Config);
            // Future providers:
            // case "datadog": return new DatadogLogDestination(config as DatadogConfig);
            default:
                return null;
        }
    }

    // -------------------------------------------------------------------------
    // Back-off tracking
    // -------------------------------------------------------------------------

    private recordFailure(destinationId: number): void {
        const current = this.failures.get(destinationId) ?? {
            consecutiveFailures: 0,
            nextRetryAt: 0,
            // Stamp the very first failure so we can measure total outage duration
            firstFailedAt: Date.now()
        };

        current.consecutiveFailures += 1;

        const scheduleIdx = Math.min(
            current.consecutiveFailures - 1,
            BACKOFF_SCHEDULE_MS.length - 1
        );
        const backoffMs = BACKOFF_SCHEDULE_MS[scheduleIdx];
        current.nextRetryAt = Date.now() + backoffMs;

        this.failures.set(destinationId, current);

        logger.debug(
            `LogStreamingManager: destination ${destinationId} failed ` +
                `(consecutive #${current.consecutiveFailures}), ` +
                `backing off for ${backoffMs / 1000}s`
        );
    }

    // -------------------------------------------------------------------------
    // DB helpers
    // -------------------------------------------------------------------------

    private async setDestinationError(
        destinationId: number,
        errorMessage: string
    ): Promise<void> {
        // Truncate to 1000 chars so it fits comfortably in the text column.
        const truncated = errorMessage.slice(0, 1000);
        try {
            await db
                .update(eventStreamingDestinations)
                .set({ lastError: truncated, lastErrorAt: Date.now() })
                .where(
                    eq(eventStreamingDestinations.destinationId, destinationId)
                );
        } catch (err) {
            logger.warn(
                `LogStreamingManager: could not persist error status for destination ${destinationId}`,
                err
            );
        }
    }

    private async clearDestinationError(destinationId: number): Promise<void> {
        try {
            // Only update if there is actually an error stored, to avoid
            // unnecessary writes on every successful poll cycle.
            await db
                .update(eventStreamingDestinations)
                .set({ lastError: null, lastErrorAt: null })
                .where(
                    eq(eventStreamingDestinations.destinationId, destinationId)
                );
        } catch (err) {
            logger.warn(
                `LogStreamingManager: could not clear error status for destination ${destinationId}`,
                err
            );
        }
    }

    private async loadEnabledDestinations(): Promise<
        EventStreamingDestination[]
    > {
        try {
            return await db
                .select()
                .from(eventStreamingDestinations)
                .where(eq(eventStreamingDestinations.enabled, true));
        } catch (err) {
            logger.error(
                "LogStreamingManager: failed to load destinations",
                err
            );
            return [];
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The cursor position just past `row`. */
function positionOf(logType: LogType, row: LogRow): CursorPosition {
    if (logType === "sshSession") {
        return {
            id: row.id,
            timestamp:
                typeof row.endedLoggedAt === "number" ? row.endedLoggedAt : 0
        };
    }
    return { id: row.id, timestamp: null };
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

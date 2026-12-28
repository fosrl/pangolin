import { db } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { clients } from "@server/db";
import { inArray, sql, SQL } from "drizzle-orm";
import logger from "@server/logger";
import { withRetry } from "@server/lib/dbRetry";

interface PeerBandwidth {
    publicKey: string;
    bytesIn: number;
    bytesOut: number;
}

interface BandwidthAccumulator {
    bytesIn: number;
    bytesOut: number;
}

// How often to flush accumulated bandwidth data to the database
const FLUSH_INTERVAL_MS = 120_000; // 120 seconds

// Clients per UPDATE statement
const BATCH_SIZE = 500;

// In-memory accumulator: publicKey -> { bytesIn, bytesOut }
let accumulator = new Map<string, BandwidthAccumulator>();

/**
 * `CASE "pubKey" WHEN key THEN amount ... ELSE 0 END`, so one UPDATE can add a
 * different amount to every client. Works on both Postgres and SQLite.
 */
function amountByPublicKey(
    entries: [string, BandwidthAccumulator][],
    pick: (entry: BandwidthAccumulator) => number
): SQL {
    const whens = entries.map(
        ([publicKey, entry]) =>
            sql`WHEN ${publicKey} THEN CAST(${pick(entry)} AS REAL)`
    );
    return sql`CASE ${clients.pubKey} ${sql.join(whens, sql` `)} ELSE 0 END`;
}

/**
 * Flush all accumulated bandwidth data to the database.
 *
 * Swaps out the accumulator before writing so that any bandwidth messages
 * received during the flush are captured in the new accumulator rather than
 * being lost or causing contention. Clients are written BATCH_SIZE at a time,
 * one UPDATE per batch. Batches that fail are re-queued into the accumulator
 * so they will be retried on the next flush.
 *
 * This function is exported so that the application's graceful-shutdown
 * cleanup handler can call it before the process exits.
 */
export async function flushBandwidthToDb(): Promise<void> {
    if (accumulator.size === 0) {
        return;
    }

    // Atomically swap out the accumulator so new data keeps flowing in
    // while we write the snapshot to the database.
    const snapshot = accumulator;
    accumulator = new Map<string, BandwidthAccumulator>();

    const currentTime = new Date().toISOString();

    // Sort by publicKey for consistent lock ordering across concurrent
    // writers.
    const sortedEntries = [...snapshot.entries()].sort(([a], [b]) =>
        a.localeCompare(b)
    );

    logger.debug(
        `Flushing accumulated bandwidth data for ${sortedEntries.length} client(s) to the database`
    );

    for (let i = 0; i < sortedEntries.length; i += BATCH_SIZE) {
        const batch = sortedEntries.slice(i, i + BATCH_SIZE);
        try {
            await withRetry(
                () =>
                    db
                        .update(clients)
                        .set({
                            // Note: bytesIn from peer goes to megabytesOut
                            // (data sent to client) and bytesOut from peer
                            // goes to megabytesIn (data received from client).
                            megabytesOut: sql`COALESCE(${clients.megabytesOut}, 0) + ${amountByPublicKey(batch, (e) => e.bytesIn)}`,
                            megabytesIn: sql`COALESCE(${clients.megabytesIn}, 0) + ${amountByPublicKey(batch, (e) => e.bytesOut)}`,
                            lastBandwidthUpdate: currentTime
                        })
                        .where(
                            inArray(
                                clients.pubKey,
                                batch.map(([publicKey]) => publicKey)
                            )
                        ),
                `flush bandwidth for ${batch.length} client(s)`
            );
        } catch (error) {
            logger.error(
                `Failed to flush bandwidth for ${batch.length} client(s), re-queuing for next cycle:`,
                error
            );

            // Re-queue the failed batch so it is retried on the next flush
            // rather than silently dropped.
            for (const [publicKey, { bytesIn, bytesOut }] of batch) {
                const existing = accumulator.get(publicKey);
                if (existing) {
                    existing.bytesIn += bytesIn;
                    existing.bytesOut += bytesOut;
                } else {
                    accumulator.set(publicKey, { bytesIn, bytesOut });
                }
            }
        }
    }
}

const flushTimer = setInterval(async () => {
    try {
        await flushBandwidthToDb();
    } catch (error) {
        logger.error(
            "Unexpected error during periodic bandwidth flush:",
            error
        );
    }
}, FLUSH_INTERVAL_MS);

// Calling unref() means this timer will not keep the Node.js event loop alive
// on its own - the process can still exit normally when there is no other work
// left.  The graceful-shutdown path (see server/cleanup.ts) will call
// flushBandwidthToDb() explicitly before process.exit(), so no data is lost.
flushTimer.unref();

export const handleReceiveBandwidthMessage: MessageHandler = async (
    context
) => {
    const { message } = context;

    if (!message.data.bandwidthData) {
        logger.warn("No bandwidth data provided");
        return;
    }

    const bandwidthData: PeerBandwidth[] = message.data.bandwidthData;

    if (!Array.isArray(bandwidthData)) {
        throw new Error("Invalid bandwidth data");
    }

    // Accumulate the incoming data in memory; the periodic timer (and the
    // shutdown hook) will take care of writing it to the database.
    for (const { publicKey, bytesIn, bytesOut } of bandwidthData) {
        // Skip peers that haven't transferred any data - writing zeros to the
        // database would be a no-op anyway.
        if (bytesIn <= 0 && bytesOut <= 0) {
            continue;
        }

        const existing = accumulator.get(publicKey);
        if (existing) {
            existing.bytesIn += bytesIn;
            existing.bytesOut += bytesOut;
        } else {
            accumulator.set(publicKey, { bytesIn, bytesOut });
        }
    }
};

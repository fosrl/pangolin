import { db, primaryDb, sites, clients } from "@server/db";
import { AnyColumn, eq, inArray, sql, SQL } from "drizzle-orm";
import logger from "@server/logger";
import cache from "#dynamic/lib/cache";
import { withRetry } from "@server/lib/dbRetry";

/**
 * Hole punch timestamps
 *
 * Gerbil reports a hole punch for every newt and olm every few seconds.
 * Writing `lastHolePunch` to the database on each one was the largest source
 * of commits on the database. Instead, the latest timestamp goes into the
 * shared cache (Redis on multi-node builds) right away, so the register and
 * get-config handlers can check it on any node, and the database copy is
 * written in batches every FLUSH_INTERVAL_MS. The database value is only used
 * by the dashboard and as a fallback when the cache has nothing.
 *
 * This has to use the global cache, not `regionalCache`. The gerbil that
 * reports the hole punch can be in a different region from the node that
 * handles the register, so the timestamp must be readable from every region.
 *
 * When Redis is configured but down, the cache would only hold the value in
 * this node's memory, and the batched database copy can be older than the
 * 12s the readers allow. In that case every hole punch is written to the
 * database right away and read back from the primary, skipping memory.
 */

const FLUSH_INTERVAL_MS = 30_000;
const BATCH_SIZE = 500;
// Long enough to cover a missed flush; readers only care about the last 12s.
const CACHE_TTL_SECONDS = 300;

const pendingSiteHolePunches = new Map<number, number>();
const pendingClientHolePunches = new Map<number, number>();

let flushTimer: NodeJS.Timeout | null = null;
let flushing: Promise<void> | null = null;

function siteKey(siteId: number): string {
    return `holepunch:site:${siteId}`;
}

function clientKey(clientId: number): string {
    return `holepunch:client:${clientId}`;
}

function latest(...values: (number | null | undefined)[]): number | null {
    let result: number | null = null;
    for (const value of values) {
        if (typeof value === "number" && (result === null || value > result)) {
            result = value;
        }
    }
    return result;
}

function queueSiteHolePunch(siteId: number, timestamp: number): void {
    pendingSiteHolePunches.set(
        siteId,
        latest(pendingSiteHolePunches.get(siteId), timestamp)!
    );
}

function queueClientHolePunch(clientId: number, timestamp: number): void {
    pendingClientHolePunches.set(
        clientId,
        latest(pendingClientHolePunches.get(clientId), timestamp)!
    );
}

/** Record a hole punch from a site's newt. */
export async function recordSiteHolePunch(
    siteId: number,
    timestamp: number
): Promise<void> {
    if (cache.isSharedBackendDown()) {
        try {
            await db
                .update(sites)
                .set({ lastHolePunch: timestamp })
                .where(eq(sites.siteId, siteId));
            // An older queued value would overwrite this one at the next flush.
            if ((pendingSiteHolePunches.get(siteId) ?? 0) <= timestamp) {
                pendingSiteHolePunches.delete(siteId);
            }
            return;
        } catch (error) {
            logger.error(
                `Failed to write hole punch for site ${siteId}, queuing it for the next flush`,
                { error }
            );
        }
        queueSiteHolePunch(siteId, timestamp);
        return;
    }

    queueSiteHolePunch(siteId, timestamp);
    await cache.set(siteKey(siteId), timestamp, CACHE_TTL_SECONDS);
}

/** Record a hole punch from a client's olm. */
export async function recordClientHolePunch(
    clientId: number,
    timestamp: number
): Promise<void> {
    if (cache.isSharedBackendDown()) {
        try {
            await db
                .update(clients)
                .set({ lastHolePunch: timestamp })
                .where(eq(clients.clientId, clientId));
            // An older queued value would overwrite this one at the next flush.
            if ((pendingClientHolePunches.get(clientId) ?? 0) <= timestamp) {
                pendingClientHolePunches.delete(clientId);
            }
            return;
        } catch (error) {
            logger.error(
                `Failed to write hole punch for client ${clientId}, queuing it for the next flush`,
                { error }
            );
        }
        queueClientHolePunch(clientId, timestamp);
        return;
    }

    queueClientHolePunch(clientId, timestamp);
    await cache.set(clientKey(clientId), timestamp, CACHE_TTL_SECONDS);
}

/**
 * The most recent hole punch for a site, in epoch seconds. Pass the
 * `lastHolePunch` column from the site row as the fallback.
 */
export async function getSiteLastHolePunch(
    siteId: number,
    dbValue: number | null
): Promise<number | null> {
    if (cache.isSharedBackendDown()) {
        const [row] = await primaryDb
            .select({ lastHolePunch: sites.lastHolePunch })
            .from(sites)
            .where(eq(sites.siteId, siteId))
            .limit(1);
        return latest(row?.lastHolePunch, dbValue);
    }

    return latest(
        await cache.get<number>(siteKey(siteId)),
        pendingSiteHolePunches.get(siteId),
        dbValue
    );
}

/**
 * The most recent hole punch for a client, in epoch seconds. Pass the
 * `lastHolePunch` column from the client row as the fallback.
 */
export async function getClientLastHolePunch(
    clientId: number,
    dbValue: number | null
): Promise<number | null> {
    if (cache.isSharedBackendDown()) {
        const [row] = await primaryDb
            .select({ lastHolePunch: clients.lastHolePunch })
            .from(clients)
            .where(eq(clients.clientId, clientId))
            .limit(1);
        return latest(row?.lastHolePunch, dbValue);
    }

    return latest(
        await cache.get<number>(clientKey(clientId)),
        pendingClientHolePunches.get(clientId),
        dbValue
    );
}

/**
 * Build `CASE <idColumn> WHEN id THEN ts ... END` so one UPDATE can set a
 * different timestamp on every row. Works on both Postgres and SQLite.
 */
function caseById(idColumn: AnyColumn, entries: [number, number][]): SQL {
    const whens = entries.map(
        ([id, ts]) => sql`WHEN ${id} THEN CAST(${ts} AS BIGINT)`
    );
    return sql`CASE ${idColumn} ${sql.join(whens, sql` `)} END`;
}

async function flushPending(
    pending: Map<number, number>,
    write: (batch: [number, number][]) => Promise<unknown>,
    label: string
): Promise<void> {
    if (pending.size === 0) {
        return;
    }

    // Sorted for a consistent row lock order across nodes.
    const entries = Array.from(pending.entries()).sort(([a], [b]) => a - b);
    pending.clear();

    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        const batch = entries.slice(i, i + BATCH_SIZE);
        try {
            await withRetry(() => write(batch), label);
        } catch (error) {
            logger.error(
                `Failed to flush ${batch.length} ${label}, re-queuing for next cycle`,
                { error }
            );
            for (const [id, ts] of batch) {
                pending.set(id, latest(pending.get(id), ts)!);
            }
        }
    }
}

async function flushAll(): Promise<void> {
    await flushPending(
        pendingSiteHolePunches,
        (batch) =>
            db
                .update(sites)
                .set({ lastHolePunch: caseById(sites.siteId, batch) })
                .where(
                    inArray(
                        sites.siteId,
                        batch.map(([id]) => id)
                    )
                ),
        "site hole punches"
    );
    await flushPending(
        pendingClientHolePunches,
        (batch) =>
            db
                .update(clients)
                .set({ lastHolePunch: caseById(clients.clientId, batch) })
                .where(
                    inArray(
                        clients.clientId,
                        batch.map(([id]) => id)
                    )
                ),
        "client hole punches"
    );
}

/** Write pending hole punch timestamps to the database. */
export async function flushHolePunchesToDb(): Promise<void> {
    // Never run two flushes at once: wait for the running one, then flush
    // whatever arrived since.
    while (flushing) {
        await flushing;
    }
    flushing = flushAll().finally(() => {
        flushing = null;
    });
    await flushing;
}

export function startHolePunchAccumulator(): void {
    if (flushTimer) {
        return;
    }
    flushTimer = setInterval(() => {
        if (flushing) {
            return;
        }
        flushHolePunchesToDb().catch((error) => {
            logger.error("Unhandled error in hole punch flush", { error });
        });
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref();
}

/** Stop the timer and write what is left. Call during graceful shutdown. */
export async function stopHolePunchAccumulator(): Promise<void> {
    if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
    }
    try {
        await flushHolePunchesToDb();
    } catch (error) {
        logger.error("Error during final hole punch flush", { error });
    }
}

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

import { build } from "@server/build";
import logger from "@server/logger";
import { db, orgs } from "@server/db";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import cache from "#private/lib/cache";
import redisManager from "#private/lib/redis";
import { getOrgTierData } from "#private/lib/billing";
import {
    getLogRateLimit,
    LOG_RATE_LIMIT_WINDOW_SECONDS,
    LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS,
    type RateLimitedLogType
} from "@server/lib/billing/logRateLimits";

/** How often each node adds its counts to the shared Redis counters. */
const SYNC_INTERVAL_MS = 5_000;

type Counter = {
    window: number;
    /** Logs written in this window by every node, as of the last sync. */
    shared: number;
    /** Logs this node allowed since the last sync. */
    pending: number;
    warned: boolean;
};

export type LogQuotaDeps = {
    getLimit: (orgId: string, type: RateLimitedLogType) => Promise<number>;
    /**
     * Add `delta` to a counter shared by every node and return its new total,
     * or null when there is no shared store, in which case each node counts
     * on its own.
     */
    addToShared: (
        key: string,
        delta: number,
        ttlSeconds: number
    ) => Promise<number | null>;
    /**
     * Called the first time this node drops an org's logs in a window.
     * Failures are logged, never thrown into the caller.
     */
    onDrop: (orgId: string, type: RateLimitedLogType) => Promise<void>;
    now: () => number;
};

/**
 * Fixed-window log counter per org and log type. Decisions are made from
 * memory so the hot path never waits on Redis; counts are pushed to Redis in
 * the background so every node sees roughly the org's total. Between syncs
 * an org can go over its limit by what other nodes allowed in that time.
 */
export class LogQuota {
    private counters = new Map<string, Counter>();

    constructor(private deps: LogQuotaDeps) {}

    private currentWindow(): number {
        return Math.floor(
            this.deps.now() / 1000 / LOG_RATE_LIMIT_WINDOW_SECONDS
        );
    }

    async consume(
        orgId: string,
        type: RateLimitedLogType,
        count: number = 1
    ): Promise<number> {
        if (count <= 0) {
            return 0;
        }

        const limit = await this.deps.getLimit(orgId, type);
        const window = this.currentWindow();
        const key = `${type}:${orgId}`;

        let counter = this.counters.get(key);
        if (!counter || counter.window !== window) {
            counter = { window, shared: 0, pending: 0, warned: false };
            this.counters.set(key, counter);
        }

        const used = counter.shared + counter.pending;
        const allowed = Math.max(0, Math.min(count, limit - used));
        counter.pending += allowed;

        if (allowed < count && !counter.warned) {
            counter.warned = true;
            logger.warn(
                `Org ${orgId} reached its ${type} log rate limit of ${limit} per ${LOG_RATE_LIMIT_WINDOW_SECONDS}s, dropping logs until the window resets`
            );
            this.deps.onDrop(orgId, type).catch((error) => {
                logger.error(
                    `Failed to record dropped ${type} logs for org ${orgId}:`,
                    error
                );
            });
        }

        return allowed;
    }

    private syncing = false;

    async sync(): Promise<void> {
        if (this.syncing) {
            return;
        }
        this.syncing = true;
        try {
            const window = this.currentWindow();
            const live: Array<[string, Counter]> = [];
            for (const [key, counter] of this.counters) {
                if (counter.window < window) {
                    this.counters.delete(key);
                } else {
                    // Synced even with nothing pending, to pick up what other
                    // nodes have written since the last sync
                    live.push([key, counter]);
                }
            }
            await Promise.all(
                live.map(([key, counter]) => this.syncCounter(key, counter))
            );
        } finally {
            this.syncing = false;
        }
    }

    private async syncCounter(key: string, counter: Counter): Promise<void> {
        const delta = counter.pending;
        counter.pending = 0;

        let total: number | null = null;
        try {
            total = await this.deps.addToShared(
                `logratelimit:${key}:${counter.window}`,
                delta,
                LOG_RATE_LIMIT_WINDOW_SECONDS * 2
            );
        } catch (error) {
            logger.debug(`Failed to sync log rate limit ${key}:`, error);
        }

        // The shared total includes this node's delta. Without one, keep
        // counting locally.
        counter.shared =
            total === null
                ? counter.shared + delta
                : Math.max(total, counter.shared + delta);
    }
}

async function getOrgLogLimit(
    orgId: string,
    type: RateLimitedLogType
): Promise<number> {
    return getLogRateLimit(await isOrgPaid(orgId), type);
}

const tierLookups = new Map<string, Promise<boolean>>();

/**
 * Whether the org has an active subscription. Read for every log, so the
 * answer is kept in this process; a plan change takes up to a few minutes to
 * apply to the limit.
 */
async function isOrgPaid(orgId: string): Promise<boolean> {
    const cacheKey = `org_${orgId}_logRateLimitPaid`;
    const cached = await cache.getLocalFirst<boolean>(cacheKey, 60);
    if (cached !== undefined) {
        return cached;
    }

    // One lookup at a time per org, so a burst of logs on a cold cache does
    // not fan out into a burst of billing queries.
    let lookup = tierLookups.get(orgId);
    if (!lookup) {
        lookup = (async () => {
            const { tier, active } = await getOrgTierData(orgId);
            const paid = active && tier !== null;
            // getOrgTierData reports free on a database error, so a free
            // answer is kept for less time than a paid one.
            await cache.set(cacheKey, paid, paid ? 300 : 60);
            return paid;
        })().finally(() => tierLookups.delete(orgId));
        tierLookups.set(orgId, lookup);
    }
    return lookup;
}

const RATE_LIMITED_AT_FIELDS = {
    request: "requestLogsRateLimitedAt",
    connection: "connectionLogsRateLimitedAt",
    dns: "dnsLogsRateLimitedAt"
} as const satisfies Record<RateLimitedLogType, keyof typeof orgs.$inferSelect>;

/** When this node last wrote each org's drop timestamp, by `${type}:${orgId}`. */
const lastDropRecorded = new Map<string, number>();

/**
 * Mark the org as rate limited so its log pages can warn about it. Written at
 * most once per LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS per org and type: this
 * node skips the write if it made one recently, and the update only matches a
 * row whose timestamp is older than that, so other nodes don't rewrite it.
 */
async function recordLogsDropped(
    orgId: string,
    type: RateLimitedLogType
): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const key = `${type}:${orgId}`;

    const last = lastDropRecorded.get(key);
    if (
        last !== undefined &&
        now - last < LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS
    ) {
        return;
    }
    lastDropRecorded.set(key, now);

    const field = RATE_LIMITED_AT_FIELDS[type];
    const column = orgs[field];

    await db
        .update(orgs)
        .set({ [field]: now })
        .where(
            and(
                eq(orgs.orgId, orgId),
                or(
                    isNull(column),
                    lt(column, now - LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS)
                )
            )
        );
}

function pruneDropRecords(): void {
    const now = Math.floor(Date.now() / 1000);
    for (const [key, at] of lastDropRecorded) {
        if (now - at >= LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS) {
            lastDropRecorded.delete(key);
        }
    }
}

async function addToRedis(
    key: string,
    delta: number,
    ttlSeconds: number
): Promise<number | null> {
    if (!redisManager.isRedisEnabled()) {
        return null;
    }
    const client = redisManager.getWriteClient();
    if (!client) {
        return null;
    }
    const results = await client
        .multi()
        .incrby(key, delta)
        .expire(key, ttlSeconds)
        .exec();
    const [error, total] = results?.[0] ?? [];
    if (error || typeof total !== "number") {
        return null;
    }
    return total;
}

const logQuota = new LogQuota({
    getLimit: getOrgLogLimit,
    addToShared: addToRedis,
    onDrop: recordLogsDropped,
    now: () => Date.now()
});

if (build === "saas") {
    const syncTimer = setInterval(() => {
        logQuota.sync().catch((error) => {
            logger.error("Error syncing log rate limits:", error);
        });
        pruneDropRecords();
    }, SYNC_INTERVAL_MS);
    syncTimer.unref();
}

/**
 * Take quota for `count` logs of `type` for an org and return how many of them
 * may be written; the caller drops the rest. Only the cloud build limits logs.
 */
export async function consumeLogQuota(
    orgId: string,
    type: RateLimitedLogType,
    count: number = 1
): Promise<number> {
    if (build !== "saas") {
        return count;
    }
    try {
        return await logQuota.consume(orgId, type, count);
    } catch (error) {
        // Never lose logs because the limiter itself failed
        logger.error("Error checking log rate limit:", error);
        return count;
    }
}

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

import { aiGovernanceLog, db, logsDb, orgs } from "@server/db";
import logger from "@server/logger";
import { and, eq, lt } from "drizzle-orm";
import cache from "#private/lib/cache";
import { calculateCutoffTimestamp } from "@server/lib/logRetention";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";

// Buffered like the DNS query log: olm already aggregates per minute, and
// rows are written in batches.
const FLUSH_INTERVAL_MS = 30_000;
const MAX_BUFFERED_RECORDS = 1000;
const INSERT_BATCH_SIZE = 200;
const RETENTION_CACHE_SECONDS = 300;

export type AiGovernanceLogRecord = typeof aiGovernanceLog.$inferInsert;

let buffer: AiGovernanceLogRecord[] = [];

/**
 * Retention in days for an org's AI governance log: 0 means do not store
 * (devices don't report events), -1 keep forever. Always 0 for an org
 * without the AI governance feature.
 */
export async function getAiGovernanceLogRetentionDays(
    orgId: string
): Promise<number> {
    const key = `org_${orgId}_aiGovernanceDays`;
    const cached = await cache.get<number>(key);
    if (cached !== undefined && cached !== null) return cached;

    const licensed = await isLicensedOrSubscribed(
        orgId,
        tierMatrix[TierFeature.AiGovernance]
    );
    let days = 0;
    if (licensed) {
        const [org] = await db
            .select({ days: orgs.settingsLogRetentionDaysAiGovernance })
            .from(orgs)
            .where(eq(orgs.orgId, orgId))
            .limit(1);
        days = org?.days ?? 0;
    }
    await cache.set(key, days, RETENTION_CACHE_SECONDS);
    return days;
}

export async function flushAiGovernanceLogToDb(): Promise<void> {
    if (buffer.length === 0) return;

    const snapshot = buffer;
    buffer = [];

    for (let i = 0; i < snapshot.length; i += INSERT_BATCH_SIZE) {
        const batch = snapshot.slice(i, i + INSERT_BATCH_SIZE);
        try {
            await logsDb.insert(aiGovernanceLog).values(batch);
        } catch (error) {
            logger.error(
                `Failed to flush AI governance log batch of ${batch.length} rows:`,
                error
            );
            buffer = [...snapshot.slice(i), ...buffer];
            const hardLimit = MAX_BUFFERED_RECORDS * 5;
            if (buffer.length > hardLimit) {
                const dropped = buffer.length - hardLimit;
                buffer = buffer.slice(dropped);
                logger.warn(
                    `AI governance log buffer overflow, dropped ${dropped} oldest rows`
                );
            }
            break;
        }
    }
}

const flushTimer = setInterval(async () => {
    try {
        await flushAiGovernanceLogToDb();
    } catch (error) {
        logger.error("Unexpected error during AI governance log flush:", error);
    }
}, FLUSH_INTERVAL_MS);
flushTimer.unref();

export function logAiGovernanceEvents(records: AiGovernanceLogRecord[]): void {
    buffer.push(...records);
    if (buffer.length >= MAX_BUFFERED_RECORDS) {
        flushAiGovernanceLogToDb().catch((error) => {
            logger.error(
                "Unexpected error during size-triggered AI governance log flush:",
                error
            );
        });
    }
}

export async function cleanUpOldAiGovernanceLogs(
    orgId: string,
    retentionDays: number
): Promise<void> {
    const cutoff = calculateCutoffTimestamp(retentionDays);
    try {
        await logsDb
            .delete(aiGovernanceLog)
            .where(
                and(
                    eq(aiGovernanceLog.orgId, orgId),
                    lt(aiGovernanceLog.timestamp, cutoff)
                )
            );
    } catch (error) {
        logger.error("Error cleaning up old AI governance logs:", error);
    }
}

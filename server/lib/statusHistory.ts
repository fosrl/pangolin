import { z } from "zod";
import { db, logsDb, statusHistory } from "@server/db";
import { and, eq, gte, lt, asc, desc, inArray, max, sql } from "drizzle-orm";
import { regionalCache as cache } from "#dynamic/lib/cache";

const STATUS_HISTORY_CACHE_TTL = 60; // seconds

function statusHistoryCacheKey(
    entityType: string,
    entityId: number,
    days: number,
    tzOffsetMinutes: number
): string {
    return `statusHistory:${entityType}:${entityId}:${days}:${tzOffsetMinutes}`;
}

// Returns the epoch seconds of the most recent local-calendar-day midnight,
// where "local" is defined by tzOffsetMinutes (minutes to ADD to UTC to get
// local time, e.g. Australia/Sydney standard time is 600). Defaults to 0
// (UTC) so callers that don't pass a timezone keep the original behavior.
function localMidnightSec(tzOffsetMinutes: number): number {
    const localNow = new Date(Date.now() + tzOffsetMinutes * 60_000);
    localNow.setUTCHours(0, 0, 0, 0);
    return Math.floor(localNow.getTime() / 1000) - tzOffsetMinutes * 60;
}

export async function getCachedStatusHistory(
    entityType: string,
    entityId: number,
    days: number,
    tzOffsetMinutes: number = 0
): Promise<StatusHistoryResponse> {
    const cacheKey = statusHistoryCacheKey(
        entityType,
        entityId,
        days,
        tzOffsetMinutes
    );
    const cached = await cache.get<StatusHistoryResponse>(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    // Anchor to local midnight (UTC when tzOffsetMinutes is 0) so the query
    // window aligns with stable calendar days for the requesting client
    const todayMidnightSec = localMidnightSec(tzOffsetMinutes);
    const startSec = todayMidnightSec - days * 86400;

    const events = await logsDb
        .select()
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, entityType),
                eq(statusHistory.entityId, entityId),
                gte(statusHistory.timestamp, startSec)
            )
        )
        .orderBy(asc(statusHistory.timestamp), asc(statusHistory.id));

    // Fetch the last known state before the window so that entities that
    // haven't changed status recently still show the correct status rather
    // than appearing as "no_data".
    const [lastKnownEvent] = await logsDb
        .select()
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, entityType),
                eq(statusHistory.entityId, entityId),
                lt(statusHistory.timestamp, startSec)
            )
        )
        .orderBy(desc(statusHistory.timestamp), desc(statusHistory.id))
        .limit(1);

    const priorStatus = lastKnownEvent?.status ?? null;

    const { buckets, totalDowntime, observedSeconds } = computeBuckets(
        events,
        days,
        priorStatus,
        tzOffsetMinutes
    );

    const result: StatusHistoryResponse = {
        entityType,
        entityId,
        days: buckets,
        overallUptimePercent: overallUptimePercent(
            totalDowntime,
            observedSeconds
        ),
        totalDowntimeSeconds: totalDowntime
    };

    await cache.set(cacheKey, result, STATUS_HISTORY_CACHE_TTL);
    return result;
}

// Uptime over the time a status was known. Days before the first status
// event (e.g. before a site was created) and time with only "unknown" status
// are left out, so a site added yesterday doesn't show 100% over 90 days.
// 100 when nothing was observed: check the days' status for no_data.
export function overallUptimePercent(
    totalDowntime: number,
    observedSeconds: number
): number {
    if (observedSeconds <= 0) return 100;
    const pct = Math.max(
        0,
        ((observedSeconds - totalDowntime) / observedSeconds) * 100
    );
    return Math.round(pct * 100) / 100;
}

// The status recorded by the most recent status history event, or null if
// the entity has none
export async function getLatestStatus(
    entityType: string,
    entityId: number
): Promise<string | null> {
    const [latest] = await logsDb
        .select({ status: statusHistory.status })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.entityType, entityType),
                eq(statusHistory.entityId, entityId)
            )
        )
        .orderBy(desc(statusHistory.timestamp), desc(statusHistory.id))
        .limit(1);

    return latest?.status ?? null;
}

export async function invalidateStatusHistoryCache(
    entityType: string,
    entityId: number
): Promise<void> {
    const prefix = `statusHistory:${entityType}:${entityId}:`;
    const keys = await cache.keysWithPrefix(prefix);
    if (keys.length > 0) {
        await cache.del(keys);
    }
}

export const statusHistoryQuerySchema = z
    .object({
        days: z
            .string()
            .optional()
            .transform((v) => (v ? parseInt(v, 10) : 90)),
        // Minutes to add to UTC to get the requesting client's local time
        // (e.g. Australia/Sydney standard time is 600). Optional and
        // defaults to 0 (UTC) so older clients keep the prior behavior.
        tzOffsetMinutes: z
            .string()
            .optional()
            .transform((v) => (v ? parseInt(v, 10) : 0))
    })
    .pipe(
        z.object({
            days: z.number().int().min(1).max(365),
            tzOffsetMinutes: z.number().int().min(-720).max(840)
        })
    );

export interface StatusHistoryDayBucket {
    date: string; // ISO date "YYYY-MM-DD"
    uptimePercent: number; // 0-100
    totalDowntimeSeconds: number;
    downtimeWindows: { start: number; end: number | null; status: string }[];
    status: "good" | "degraded" | "bad" | "no_data" | "unknown";
}

export interface StatusHistoryResponse {
    entityType: string;
    entityId: number;
    days: StatusHistoryDayBucket[];
    overallUptimePercent: number;
    totalDowntimeSeconds: number;
}

export function computeBuckets(
    events: {
        entityType: string;
        entityId: number;
        orgId: string;
        status: string;
        timestamp: number;
        id: number;
    }[],
    days: number,
    priorStatus: string | null = null,
    tzOffsetMinutes: number = 0
): {
    buckets: StatusHistoryDayBucket[];
    totalDowntime: number;
    /** seconds with a known (not "unknown") status, the base for uptime */
    observedSeconds: number;
} {
    const nowSec = Math.floor(Date.now() / 1000);

    // Anchor bucket boundaries to local midnight (UTC when tzOffsetMinutes is
    // 0) so dates are stable calendar days for the requesting client and
    // don't drift as the cache expires and is recomputed
    const todayMidnightSec = localMidnightSec(tzOffsetMinutes);

    // Several status changes can land in the same second (e.g. a resource
    // going degraded -> healthy as each target reports in), and the database
    // does not keep a stable order for rows with equal timestamps. Order by id
    // as well so the last event of the second is the one that was written last.
    events = [...events].sort(
        (a, b) => a.timestamp - b.timestamp || a.id - b.id
    );

    const buckets: StatusHistoryDayBucket[] = [];
    let totalDowntime = 0;
    let observedSeconds = 0;

    for (let d = 0; d < days; d++) {
        const dayStartSec = todayMidnightSec - (days - 1 - d) * 86400;
        const dayEndSec = dayStartSec + 86400;

        const dayEvents = events.filter(
            (e) => e.timestamp >= dayStartSec && e.timestamp < dayEndSec
        );

        // Determine the status at the start of this day (last event before dayStart)
        const lastBeforeDay = [...events]
            .filter((e) => e.timestamp < dayStartSec)
            .at(-1);

        // Fall back to the last known state before the entire query window
        // so that entities that haven't generated events recently still show
        // as their actual status rather than "no_data".
        const currentStatus = lastBeforeDay?.status ?? priorStatus ?? null;

        const windows: { start: number; end: number | null; status: string }[] =
            [];
        let dayDowntime = 0;
        let dayDegradedTime = 0;
        let dayUnknownTime = 0;

        let windowStart = dayStartSec;
        let windowStatus = currentStatus;

        for (const evt of dayEvents) {
            if (windowStatus === "unknown") {
                dayUnknownTime += evt.timestamp - windowStart;
            }
            if (windowStatus !== null && windowStatus !== evt.status) {
                const windowEnd = evt.timestamp;
                const isDown =
                    windowStatus === "offline" || windowStatus === "unhealthy";
                const isDegraded = windowStatus === "degraded";
                if (isDown) {
                    dayDowntime += windowEnd - windowStart;
                    windows.push({
                        start: windowStart,
                        end: windowEnd,
                        status: windowStatus
                    });
                } else if (isDegraded) {
                    dayDegradedTime += windowEnd - windowStart;
                    windows.push({
                        start: windowStart,
                        end: windowEnd,
                        status: windowStatus
                    });
                }
            }
            windowStart = evt.timestamp;
            windowStatus = evt.status;
        }

        // Close the final window at the end of the day (or now if day hasn't ended)
        if (windowStatus !== null) {
            const finalEnd = Math.min(dayEndSec, nowSec);
            if (windowStatus === "unknown" && finalEnd > windowStart) {
                dayUnknownTime += finalEnd - windowStart;
            }
            const isDown =
                windowStatus === "offline" || windowStatus === "unhealthy";
            const isDegraded = windowStatus === "degraded";
            if (isDown && finalEnd > windowStart) {
                dayDowntime += finalEnd - windowStart;
                windows.push({
                    start: windowStart,
                    end: finalEnd,
                    status: windowStatus
                });
            } else if (isDegraded && finalEnd > windowStart) {
                dayDegradedTime += finalEnd - windowStart;
                windows.push({
                    start: windowStart,
                    end: finalEnd,
                    status: windowStatus
                });
            }
        }

        totalDowntime += dayDowntime;

        // Only the part of the day with a known status counts: from the day's
        // start when the status was already known, else from its first event
        // (e.g. the day a site was created), minus time spent "unknown"
        const observedStart =
            currentStatus !== null
                ? dayStartSec
                : (dayEvents[0]?.timestamp ?? dayEndSec);
        const observedDayLength = Math.max(
            0,
            Math.min(dayEndSec, nowSec) - observedStart - dayUnknownTime
        );
        observedSeconds += observedDayLength;
        const uptimePct =
            observedDayLength > 0
                ? Math.max(
                      0,
                      ((observedDayLength - dayDowntime - dayDegradedTime) /
                          observedDayLength) *
                          100
                  )
                : 100;

        // Shift by the client's offset before formatting so the label reflects
        // their local calendar date rather than the UTC date of dayStartSec
        const dateStr = new Date((dayStartSec + tzOffsetMinutes * 60) * 1000)
            .toISOString()
            .slice(0, 10);

        const hasAnyData = currentStatus !== null || dayEvents.length > 0;

        // The whole observable window is "unknown" if every status we have seen is unknown
        const allStatuses = [
            ...(currentStatus !== null ? [currentStatus] : []),
            ...dayEvents.map((e) => e.status)
        ];
        const onlyUnknownData =
            hasAnyData && allStatuses.every((s) => s === "unknown");

        let status: StatusHistoryDayBucket["status"] = "no_data";
        if (hasAnyData) {
            if (onlyUnknownData) {
                status = "unknown";
            } else if (dayDowntime > 0 && uptimePct < 50) {
                status = "bad";
            } else if (dayDowntime > 0 || dayDegradedTime > 0) {
                status = "degraded";
            } else {
                status = "good";
            }
        }

        buckets.push({
            date: dateStr,
            uptimePercent: Math.round(uptimePct * 100) / 100,
            totalDowntimeSeconds: dayDowntime,
            downtimeWindows: windows,
            status
        });
    }
    return { buckets, totalDowntime, observedSeconds };
}

export type BatchedStatusHistoryResponse = Record<
    string,
    StatusHistoryResponse
>;

// Only rows of orgId are read: the ids come from the query string and are not
// checked against the org, so another org's ids read as having no data.
export async function getBatchedStatusHistory(
    orgId: string,
    entityType: string,
    entityIds: number[],
    days: number,
    tzOffsetMinutes: number = 0
): Promise<BatchedStatusHistoryResponse> {
    // Anchor to local midnight (UTC when tzOffsetMinutes is 0) so the query
    // window aligns with stable calendar days for the requesting client
    const todayMidnightSec = localMidnightSec(tzOffsetMinutes);
    const startSec = todayMidnightSec - days * 86400;

    const events = await logsDb
        .select()
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.orgId, orgId),
                eq(statusHistory.entityType, entityType),
                inArray(statusHistory.entityId, entityIds),
                gte(statusHistory.timestamp, startSec)
            )
        )
        .orderBy(asc(statusHistory.timestamp), asc(statusHistory.id));

    // Fetch the last known state before the window so that entities that
    // haven't changed status recently still show the correct status rather
    // than appearing as "no_data".

    /**
     * If we used only postgres, we would have used `SELECT DISTINCT ON` to get the
     * latest event for each `entityId`,
     * but it doesn't work on SQLite, so instead we use a subquery,
     * the `ROW_NUMBER() OVER PARTITION` allows to assign a number
     * to each row ordered by the timestamp, the number 1 is the first one appearing in
     * the specified order, then the next and more, we only want the highest timestamp,
     * so we get for `row_number=1`
     */
    const lastKnowEventsSub = logsDb
        .select({
            entityId: statusHistory.entityId,
            status: statusHistory.status,
            timestamp: statusHistory.timestamp,
            row_number:
                sql<number>`ROW_NUMBER() OVER (PARTITION BY ${statusHistory.entityId} ORDER BY ${statusHistory.timestamp} DESC, ${statusHistory.id} DESC)`.as(
                    "row_number"
                )
        })
        .from(statusHistory)
        .where(
            and(
                eq(statusHistory.orgId, orgId),
                eq(statusHistory.entityType, entityType),
                inArray(statusHistory.entityId, entityIds),
                lt(statusHistory.timestamp, startSec)
            )
        )
        .as("sub");

    const lastKnownEvents = await logsDb
        .select({
            entityId: lastKnowEventsSub.entityId,
            status: lastKnowEventsSub.status,
            timestamp: lastKnowEventsSub.timestamp
        })
        .from(lastKnowEventsSub)
        .where(eq(lastKnowEventsSub.row_number, 1));

    const eventStatusMap: Record<
        number,
        {
            events: typeof events;
            lastKnownEvent: (typeof lastKnownEvents)[number] | null;
        }
    > = {};

    for (const entityId of entityIds) {
        eventStatusMap[entityId] = {
            events: events.filter((ev) => ev.entityId === entityId),
            lastKnownEvent:
                lastKnownEvents.find((ev) => ev.entityId === entityId) ?? null
        };
    }

    const result: BatchedStatusHistoryResponse = {};

    for (const entityId in eventStatusMap) {
        const event = eventStatusMap[Number(entityId)];
        const priorStatus = event.lastKnownEvent?.status ?? null;

        const { buckets, totalDowntime, observedSeconds } = computeBuckets(
            event.events,
            days,
            priorStatus,
            tzOffsetMinutes
        );

        result[entityId] = {
            entityType,
            entityId: Number(entityId),
            days: buckets,
            overallUptimePercent: overallUptimePercent(
                totalDowntime,
                observedSeconds
            ),
            totalDowntimeSeconds: totalDowntime
        };
    }
    return result;
}

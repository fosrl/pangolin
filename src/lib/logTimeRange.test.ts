import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    getLogTimeRange,
    logDateRangeFromUrlParams,
    logDateRangeToUrlParams
} from "./logTimeRange";

// The picker hands over the day at local midnight plus a separate time.
function day(y: number, m: number, d: number) {
    return new Date(y, m - 1, d);
}

describe("getLogTimeRange", () => {
    it("applies picked times to a range within one day", () => {
        const { timeStart, timeEnd } = getLogTimeRange({
            startDate: { date: day(2026, 12, 9), time: "14:00" },
            endDate: { date: day(2026, 12, 9), time: "14:30:15" }
        });

        assert.equal(timeStart, new Date(2026, 11, 9, 14, 0, 0).toISOString());
        assert.equal(timeEnd, new Date(2026, 11, 9, 14, 30, 15).toISOString());
        // Both on the same day, but still a 30 minute window, not zero
        assert.equal(
            Date.parse(timeEnd!) - Date.parse(timeStart!),
            (30 * 60 + 15) * 1000
        );
    });

    it("runs an end with no time up to the current time of day", () => {
        const now = new Date(2026, 11, 9, 16, 45, 30, 250);
        const { timeStart, timeEnd } = getLogTimeRange(
            {
                startDate: { date: day(2026, 12, 2) },
                endDate: { date: day(2026, 12, 9) }
            },
            now
        );

        assert.equal(timeStart, day(2026, 12, 2).toISOString());
        assert.equal(timeEnd, now.toISOString());
    });

    it("leaves unset ends undefined so the server defaults apply", () => {
        assert.deepEqual(getLogTimeRange({}), {
            timeStart: undefined,
            timeEnd: undefined
        });
    });
});

describe("log date range URL params", () => {
    it("keeps picked times across a round trip through the URL", () => {
        const startDate = { date: day(2026, 12, 9), time: "14:00" };
        const endDate = { date: day(2026, 12, 9), time: "14:30" };
        const params = new URLSearchParams(
            logDateRangeToUrlParams(startDate, endDate)
        );

        assert.deepEqual(logDateRangeFromUrlParams(params), {
            startDate,
            endDate
        });
    });

    it("reads links from before startTime/endTime existed", () => {
        const params = new URLSearchParams({
            start: day(2026, 12, 2).toISOString(),
            end: day(2026, 12, 9).toISOString()
        });

        assert.deepEqual(logDateRangeFromUrlParams(params), {
            startDate: { date: day(2026, 12, 2), time: undefined },
            endDate: { date: day(2026, 12, 9), time: undefined }
        });
    });

    it("returns null without start and end", () => {
        assert.equal(logDateRangeFromUrlParams(new URLSearchParams()), null);
    });
});

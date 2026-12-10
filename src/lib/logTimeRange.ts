// Matches DateTimeValue from @app/components/DateTimePicker, declared here so
// this module doesn't import a client component.
type DateTimeValue = {
    date?: Date;
    time?: string;
};

/**
 * Turn the log pages' date range into the timeStart/timeEnd ISO strings the
 * log query and export endpoints take. The picker keeps the day (`date`, at
 * midnight) and the time of day (`time`, "HH:MM[:SS]") apart, so the time
 * has to be applied on top of the date. An end with no time means "up to
 * now" on that day.
 *
 * The table query and the CSV export must both use this, or the export asks
 * for a different window than the one on screen.
 */
export function getLogTimeRange(
    range: { startDate?: DateTimeValue; endDate?: DateTimeValue },
    now: Date = new Date()
): { timeStart?: string; timeEnd?: string } {
    let timeStart: string | undefined;
    let timeEnd: string | undefined;

    if (range.startDate?.date) {
        const dt = new Date(range.startDate.date);
        if (range.startDate.time) {
            const [h, m, s] = range.startDate.time.split(":").map(Number);
            dt.setHours(h, m, s || 0);
        }
        timeStart = dt.toISOString();
    }

    if (range.endDate?.date) {
        const dt = new Date(range.endDate.date);
        if (range.endDate.time) {
            const [h, m, s] = range.endDate.time.split(":").map(Number);
            dt.setHours(h, m, s || 0);
        } else {
            dt.setHours(
                now.getHours(),
                now.getMinutes(),
                now.getSeconds(),
                now.getMilliseconds()
            );
        }
        timeEnd = dt.toISOString();
    }

    return { timeStart, timeEnd };
}

type LogDateRange = { startDate: DateTimeValue; endDate: DateTimeValue };

/**
 * The URL params that keep the log pages' date range across reloads and
 * shared links. The picked time of day goes in startTime/endTime next to
 * start/end, so links saved before those params existed still load.
 */
export function logDateRangeToUrlParams(
    startDate: DateTimeValue,
    endDate: DateTimeValue
) {
    return {
        start: startDate.date?.toISOString() || "",
        end: endDate.date?.toISOString() || "",
        startTime: startDate.time || "",
        endTime: endDate.time || ""
    };
}

/** Read back what logDateRangeToUrlParams wrote; null if start/end are absent. */
export function logDateRangeFromUrlParams(searchParams: {
    get(name: string): string | null;
}): LogDateRange | null {
    const start = searchParams.get("start");
    const end = searchParams.get("end");
    if (!start || !end) {
        return null;
    }
    return {
        startDate: {
            date: new Date(start),
            time: searchParams.get("startTime") || undefined
        },
        endDate: {
            date: new Date(end),
            time: searchParams.get("endTime") || undefined
        }
    };
}

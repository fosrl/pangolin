import { z } from "zod";
import type { OperationKey } from "../operations";
import { defineTool, orgIdInput, type AnyTool } from "../tool";

const SOURCES = {
    sites: {
        op: "GET /org/{orgId}/site-status-histories",
        idsParam: "siteIds"
    },
    public_resources: {
        op: "GET /org/{orgId}/public-resource-status-histories",
        idsParam: "resourceIds"
    },
    health_checks: {
        op: "GET /org/{orgId}/health-check-status-histories",
        idsParam: "healthCheckIds"
    }
} as const satisfies Record<string, { op: OperationKey; idsParam: string }>;

type Day = {
    date: string;
    uptimePercent: number;
    totalDowntimeSeconds: number;
    downtimeWindows: { start: number; end: number | null; status: string }[];
    status: string;
};

type History = {
    days: Day[];
    overallUptimePercent: number;
    totalDowntimeSeconds: number;
};

/** One item's history, cut to what an agent reads: totals and the bad days. */
function summarize(history: History | undefined, includeAllDays: boolean) {
    const days = history?.days ?? [];
    const daysWithData = days.filter(
        (d) => d.status !== "no_data" && d.status !== "unknown"
    );
    // nothing recorded in the window: there is no uptime to report, and the
    // API's percentage (100) would read as "never down"
    if (!history || daysWithData.length === 0) {
        return {
            noData: true,
            note: "No status was recorded in this period (new, never connected, or not monitored)."
        };
    }
    const withDowntime = days.filter(
        (d) => d.status === "bad" || d.status === "degraded"
    );
    return {
        overallUptimePercent: history.overallUptimePercent,
        totalDowntimeSeconds: history.totalDowntimeSeconds,
        daysWithData: daysWithData.length,
        firstDayWithData: daysWithData[0].date,
        daysWithDowntime: (includeAllDays ? days : withDowntime).map((d) => ({
            date: d.date,
            status: d.status,
            uptimePercent: d.uptimePercent,
            downtimeSeconds: d.totalDowntimeSeconds,
            windows: d.downtimeWindows.map((w) => ({
                start: new Date(w.start * 1000).toISOString(),
                end: w.end ? new Date(w.end * 1000).toISOString() : null,
                status: w.status
            }))
        }))
    };
}

const getUptimeHistory = defineTool({
    name: "get_uptime_history",
    title: "Get uptime history",
    description:
        "Get the uptime of sites (online/offline), public resources (from their targets' health checks) or health checks over the last days. For each ID it returns the uptime percentage over the time a status was recorded (from firstDayWithData; noData when nothing was recorded), total downtime and the days with downtime, each with its outage windows. Use it to answer 'was X down', 'how reliable is Y' or 'when did Z start failing'. Health checks need Cloud or Enterprise.",
    kind: "read",
    operations: [
        "GET /org/{orgId}/site-status-histories",
        "GET /org/{orgId}/public-resource-status-histories"
    ],
    optionalOperations: ["GET /org/{orgId}/health-check-status-histories"],
    input: () =>
        z.object({
            orgId: orgIdInput,
            of: z
                .enum(["sites", "public_resources", "health_checks"])
                .describe("What the IDs are."),
            ids: z
                .array(z.number().int().positive())
                .min(1)
                .max(50)
                .describe(
                    "siteIds, resourceIds or health check IDs (from the list tools)."
                ),
            days: z
                .number()
                .int()
                .min(1)
                .max(365)
                .optional()
                .describe("How many days back (default 30)."),
            tzOffsetMinutes: z
                .number()
                .int()
                .min(-720)
                .max(840)
                .optional()
                .describe(
                    "Minutes to add to UTC for the user's time zone, so days start at their midnight (e.g. 600 for Sydney, -300 for New York)."
                ),
            includeAllDays: z
                .boolean()
                .optional()
                .describe("Also return days without downtime.")
        }),
    run: async (input, ctx) => {
        const source = SOURCES[input.of];
        if (!ctx.catalog.has(source.op)) {
            throw new Error(
                `${input.of.replace("_", " ")} history isn't available on this server's edition.`
            );
        }
        const data = (await ctx.api.call(source.op, {
            params: { orgId: input.orgId },
            query: {
                [source.idsParam]: input.ids,
                days: input.days ?? 30,
                tzOffsetMinutes: input.tzOffsetMinutes ?? 0
            }
        })) as Record<string, History>;
        return {
            days: input.days ?? 30,
            items: Object.fromEntries(
                input.ids.map((id) => [
                    id,
                    summarize(
                        data?.[id] ?? data?.[String(id)],
                        input.includeAllDays ?? false
                    )
                ])
            )
        };
    }
});

export const uptimeTools: AnyTool[] = [getUptimeHistory];

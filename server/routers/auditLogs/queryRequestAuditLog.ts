import {
    logsDb,
    requestAuditLog,
    resources,
    siteResources,
    db,
    primaryDb
} from "@server/db";
import { registry } from "@server/openApi";
import { RequestAuditLogSchema } from "@server/routers/auditLogs/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { NextFunction } from "express";
import { Request, Response } from "express";
import {
    eq,
    gt,
    lt,
    and,
    count,
    desc,
    inArray,
    isNull,
    or,
    sql
} from "drizzle-orm";
import { OpenAPITags } from "@server/openApi";
import { z } from "zod";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { fromError } from "zod-validation-error";
import { QueryRequestAuditLogResponse } from "@server/routers/auditLogs/types";
import response from "@server/lib/response";
import logger from "@server/logger";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import {
    getActorFilterAttributes,
    withActorDisplayNames
} from "@server/routers/auditLogs/actorNames";

export const queryAccessAuditLogsQuery = z.strictObject({
    // iso string just validate its a parseable date
    timeStart: z
        .string()
        .refine((val) => !isNaN(Date.parse(val)), {
            error: "timeStart must be a valid ISO date string"
        })
        .transform((val) => Math.floor(new Date(val).getTime() / 1000))
        .prefault(() => getSevenDaysAgo().toISOString())
        .openapi({
            type: "string",
            format: "date-time",
            description:
                "Start time as ISO date string (defaults to 7 days ago)"
        }),
    timeEnd: z
        .string()
        .refine((val) => !isNaN(Date.parse(val)), {
            error: "timeEnd must be a valid ISO date string"
        })
        .transform((val) => Math.floor(new Date(val).getTime() / 1000))
        .prefault(() => new Date().toISOString())
        .openapi({
            type: "string",
            format: "date-time",
            description:
                "End time as ISO date string (defaults to current time)"
        }),
    action: z
        .union([z.boolean(), z.string()])
        .transform((val) => (typeof val === "string" ? val === "true" : val))
        .optional(),
    method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]).optional(),
    reason: z
        .string()
        .optional()
        .transform(Number)
        .pipe(z.int().positive())
        .optional(),
    resourceId: z
        .string()
        .optional()
        .transform(Number)
        .pipe(z.int().positive())
        .optional(),
    actor: z.string().optional(),
    actorId: z.string().optional(),
    location: z.string().optional(),
    host: z.string().optional(),
    path: z.string().optional(),
    limit: z
        .string()
        .optional()
        .default("1000")
        .transform(Number)
        .pipe(z.int().positive()),
    offset: z
        .string()
        .optional()
        .default("0")
        .transform(Number)
        .pipe(z.int().nonnegative()),
    ip: z
        .preprocess((val) => {
            if (val === undefined || val === null || val === "") {
                return undefined;
            }
            if (Array.isArray(val)) {
                return val;
            }
            // the array is returned as this
            if (typeof val === "string") {
                return val.split(",");
            }
            return undefined;
        }, z.array(z.string()))
        .optional()
        .catch([])
        .openapi({
            type: "array",
            description: "Filter by IP adresses"
        })
});

export const queryRequestAuditLogsParams = z.object({
    orgId: z.string()
});

export const queryRequestAuditLogsCombined = queryAccessAuditLogsQuery.merge(
    queryRequestAuditLogsParams
);
type Q = z.infer<typeof queryRequestAuditLogsCombined>;

// Org logs can hold millions of rows in a time window, so nothing here may read
// all of them or it hits the database statement timeout.
export const REQUEST_LOG_COUNT_LIMIT = 10_000;
const FILTER_SAMPLE_SIZE = 10_000;

function sortNamedFilterOptions<T extends { id: number; name: string | null }>(
    items: T[]
): T[] {
    return [...items].sort((a, b) => {
        const nameA = a.name ?? "";
        const nameB = b.name ?? "";

        if (nameA < nameB) return -1;
        if (nameA > nameB) return 1;

        return a.id - b.id;
    });
}

// Matches one org's rows in a time window. The org is matched with row
// comparisons rather than `orgId = x`: with an equality, Postgres can pick the
// timestamp-only index for a large org and read millions of other orgs' rows.
// Order by `newestFirst` so it stays on the (orgId, timestamp) index. The plain
// timestamp bounds are still needed to prune partitions.
function inOrgTimeRange(orgId: string, timeStart: number, timeEnd: number) {
    const key = sql`(${requestAuditLog.orgId}, ${requestAuditLog.timestamp})`;
    return and(
        sql`${key} > (${orgId}, ${timeStart})`,
        sql`${key} < (${orgId}, ${timeEnd})`,
        gt(requestAuditLog.timestamp, timeStart),
        lt(requestAuditLog.timestamp, timeEnd)
    );
}

const newestFirst = [
    desc(requestAuditLog.orgId),
    desc(requestAuditLog.timestamp)
];

function getWhere(data: Q) {
    return and(
        inOrgTimeRange(data.orgId, data.timeStart, data.timeEnd),
        data.resourceId
            ? or(
                  eq(requestAuditLog.resourceId, data.resourceId),
                  eq(requestAuditLog.siteResourceId, data.resourceId)
              )
            : undefined,
        data.actor ? eq(requestAuditLog.actor, data.actor) : undefined,
        data.actorId ? eq(requestAuditLog.actorId, data.actorId) : undefined,
        data.method ? eq(requestAuditLog.method, data.method) : undefined,
        data.reason ? eq(requestAuditLog.reason, data.reason) : undefined,
        data.host ? eq(requestAuditLog.host, data.host) : undefined,
        data.location ? eq(requestAuditLog.location, data.location) : undefined,
        data.path ? eq(requestAuditLog.path, data.path) : undefined,
        data.action !== undefined
            ? eq(requestAuditLog.action, data.action)
            : undefined,
        data.ip && data.ip.length > 0
            ? inArray(requestAuditLog.ip, data.ip)
            : undefined
    );
}

export function queryRequest(data: Q) {
    return logsDb
        .select({
            id: requestAuditLog.id,
            timestamp: requestAuditLog.timestamp,
            orgId: requestAuditLog.orgId,
            action: requestAuditLog.action,
            reason: requestAuditLog.reason,
            actorType: requestAuditLog.actorType,
            actor: requestAuditLog.actor,
            actorId: requestAuditLog.actorId,
            resourceId: requestAuditLog.resourceId,
            siteResourceId: requestAuditLog.siteResourceId,
            ip: requestAuditLog.ip,
            location: requestAuditLog.location,
            userAgent: requestAuditLog.userAgent,
            metadata: requestAuditLog.metadata,
            headers: requestAuditLog.headers,
            query: requestAuditLog.query,
            originalRequestURL: requestAuditLog.originalRequestURL,
            scheme: requestAuditLog.scheme,
            host: requestAuditLog.host,
            path: requestAuditLog.path,
            method: requestAuditLog.method,
            tls: requestAuditLog.tls
        })
        .from(requestAuditLog)
        .where(getWhere(data))
        .orderBy(...newestFirst, desc(requestAuditLog.id));
}

async function enrichWithResourceDetails(
    logs: Awaited<ReturnType<typeof queryRequest>>
) {
    const resourceIds = logs
        .map((log) => log.resourceId)
        .filter((id): id is number => id !== null && id !== undefined);

    const siteResourceIds = logs
        .filter((log) => log.resourceId == null && log.siteResourceId != null)
        .map((log) => log.siteResourceId)
        .filter((id): id is number => id !== null && id !== undefined);

    if (resourceIds.length === 0 && siteResourceIds.length === 0) {
        return logs.map((log) => ({
            ...log,
            resourceName: null,
            resourceNiceId: null
        }));
    }

    const resourceMap = new Map<
        number,
        { name: string | null; niceId: string | null }
    >();

    if (resourceIds.length > 0) {
        const resourceDetails = await primaryDb
            .select({
                resourceId: resources.resourceId,
                name: resources.name,
                niceId: resources.niceId
            })
            .from(resources)
            .where(inArray(resources.resourceId, resourceIds));

        for (const r of resourceDetails) {
            resourceMap.set(r.resourceId, { name: r.name, niceId: r.niceId });
        }
    }

    const siteResourceMap = new Map<
        number,
        { name: string | null; niceId: string | null }
    >();

    if (siteResourceIds.length > 0) {
        const siteResourceDetails = await primaryDb
            .select({
                siteResourceId: siteResources.siteResourceId,
                name: siteResources.name,
                niceId: siteResources.niceId
            })
            .from(siteResources)
            .where(inArray(siteResources.siteResourceId, siteResourceIds));

        for (const r of siteResourceDetails) {
            siteResourceMap.set(r.siteResourceId, {
                name: r.name,
                niceId: r.niceId
            });
        }
    }

    // Enrich logs with resource details
    return logs.map((log) => {
        if (log.resourceId != null) {
            const details = resourceMap.get(log.resourceId);
            return {
                ...log,
                resourceName: details?.name ?? null,
                resourceNiceId: details?.niceId ?? null
            };
        } else if (log.siteResourceId != null) {
            const details = siteResourceMap.get(log.siteResourceId);
            return {
                ...log,
                resourceId: log.siteResourceId,
                resourceName: details?.name ?? null,
                resourceNiceId: details?.niceId ?? null
            };
        }
        return { ...log, resourceName: null, resourceNiceId: null };
    });
}

// Counts matching rows, stopping at `limit`
export function countRequestQuery(data: Q, limit: number) {
    const matches = logsDb
        .select({ timestamp: requestAuditLog.timestamp })
        .from(requestAuditLog)
        .where(getWhere(data))
        .orderBy(...newestFirst)
        .limit(limit)
        .as("matches");
    return logsDb.select({ count: count() }).from(matches);
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/request",
    description: "Query the request audit log for an organization",
    tags: [OpenAPITags.Logs],
    request: {
        query: queryAccessAuditLogsQuery,
        params: queryRequestAuditLogsParams
    },
    responses: createApiSuccessResponses(RequestAuditLogSchema)
});

async function queryUniqueFilterAttributes(
    timeStart: number,
    timeEnd: number,
    orgId: string
) {
    // Options come from the newest rows in the window only
    const recent = logsDb
        .select({
            actor: requestAuditLog.actor,
            actorType: requestAuditLog.actorType,
            actorId: requestAuditLog.actorId,
            location: requestAuditLog.location,
            host: requestAuditLog.host,
            path: requestAuditLog.path,
            resourceId: requestAuditLog.resourceId,
            siteResourceId: requestAuditLog.siteResourceId
        })
        .from(requestAuditLog)
        .where(inOrgTimeRange(orgId, timeStart, timeEnd))
        .orderBy(...newestFirst)
        .limit(FILTER_SAMPLE_SIZE)
        .as("recent");

    const DISTINCT_LIMIT = 500;

    // Run all queries in parallel
    const [
        uniqueActors,
        uniqueLocations,
        uniqueHosts,
        uniquePaths,
        uniqueResources,
        uniqueSiteResources
    ] = await Promise.all([
        logsDb
            .selectDistinct({
                actor: recent.actor,
                actorType: recent.actorType,
                actorId: recent.actorId
            })
            .from(recent)
            .limit(DISTINCT_LIMIT + 1),
        logsDb
            .selectDistinct({ locations: recent.location })
            .from(recent)
            .limit(DISTINCT_LIMIT + 1),
        logsDb
            .selectDistinct({ hosts: recent.host })
            .from(recent)
            .limit(DISTINCT_LIMIT + 1),
        logsDb
            .selectDistinct({ paths: recent.path })
            .from(recent)
            .limit(DISTINCT_LIMIT + 1),
        logsDb
            .selectDistinct({ id: recent.resourceId })
            .from(recent)
            .limit(DISTINCT_LIMIT + 1),
        logsDb
            .selectDistinct({ id: recent.siteResourceId })
            .from(recent)
            .where(isNull(recent.resourceId))
            .limit(DISTINCT_LIMIT + 1)
    ]);

    // TODO: for stuff like the paths this is too restrictive so lets just show some of the paths and the user needs to
    // refine the time range to see what they need to see
    // if (
    //     uniqueActors.length > DISTINCT_LIMIT ||
    //     uniqueLocations.length > DISTINCT_LIMIT ||
    //     uniqueHosts.length > DISTINCT_LIMIT ||
    //     uniquePaths.length > DISTINCT_LIMIT ||
    //     uniqueResources.length > DISTINCT_LIMIT
    // ) {
    //     throw new Error("Too many distinct filter attributes to retrieve. Please refine your time range.");
    // }

    // Fetch resource names from main database for the unique resource IDs
    const resourceIds = uniqueResources
        .map((row) => row.id)
        .filter((id): id is number => id !== null);

    const siteResourceIds = uniqueSiteResources
        .map((row) => row.id)
        .filter((id): id is number => id !== null);

    let resourcesWithNames: Array<{ id: number; name: string | null }> = [];

    if (resourceIds.length > 0) {
        const resourceDetails = await primaryDb
            .select({
                resourceId: resources.resourceId,
                name: resources.name
            })
            .from(resources)
            .where(inArray(resources.resourceId, resourceIds));

        resourcesWithNames = [
            ...resourcesWithNames,
            ...resourceDetails.map((r) => ({
                id: r.resourceId,
                name: r.name
            }))
        ];
    }

    if (siteResourceIds.length > 0) {
        const siteResourceDetails = await primaryDb
            .select({
                siteResourceId: siteResources.siteResourceId,
                name: siteResources.name
            })
            .from(siteResources)
            .where(inArray(siteResources.siteResourceId, siteResourceIds));

        resourcesWithNames = [
            ...resourcesWithNames,
            ...siteResourceDetails.map((r) => ({
                id: r.siteResourceId,
                name: r.name
            }))
        ];
    }

    return {
        ...(await getActorFilterAttributes(uniqueActors)),
        resources: sortNamedFilterOptions(resourcesWithNames),
        locations: uniqueLocations
            .map((row) => row.locations)
            .filter((location): location is string => location !== null),
        hosts: uniqueHosts
            .map((row) => row.hosts)
            .filter((host): host is string => host !== null),
        paths: uniquePaths
            .map((row) => row.paths)
            .filter((path): path is string => path !== null)
    };
}

export async function queryRequestAuditLogs(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedQuery = queryAccessAuditLogsQuery.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error)
                )
            );
        }

        const parsedParams = queryRequestAuditLogsParams.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error)
                )
            );
        }

        const data = { ...parsedQuery.data, ...parsedParams.data };

        const baseQuery = queryRequest(data);

        const logsRaw = await baseQuery.limit(data.limit).offset(data.offset);

        // Enrich with resource details (handles cross-database scenario)
        const log = await withActorDisplayNames(
            await enrichWithResourceDetails(logsRaw)
        );

        const totalCountResult = await countRequestQuery(
            data,
            REQUEST_LOG_COUNT_LIMIT
        );
        const totalCount = totalCountResult[0].count;

        const filterAttributes = await queryUniqueFilterAttributes(
            data.timeStart,
            data.timeEnd,
            data.orgId
        );

        return response<QueryRequestAuditLogResponse>(res, {
            data: {
                log: log,
                pagination: {
                    total: totalCount,
                    limit: data.limit,
                    offset: data.offset
                },
                filterAttributes
            },
            success: true,
            error: false,
            message: "Request audit logs retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        // if the message is "Too many distinct filter attributes to retrieve. Please refine your time range.", return a 400 and the message
        if (
            error instanceof Error &&
            error.message ===
                "Too many distinct filter attributes to retrieve. Please refine your time range."
        ) {
            return next(createHttpError(HttpCode.BAD_REQUEST, error.message));
        }
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

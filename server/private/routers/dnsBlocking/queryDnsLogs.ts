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

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    clients,
    dnsBlockLists,
    dnsQueryLog,
    dnsQueryLogLists,
    driver,
    logsDb,
    primaryDb,
    users
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createCsvResponses } from "@server/lib/openapi/createApiResponseSchema";
import {
    and,
    count,
    desc,
    eq,
    gte,
    inArray,
    lte,
    sql,
    type SQL
} from "drizzle-orm";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { getUserNames } from "@server/lib/userDisplayNames";
import { generateCSV } from "@server/routers/auditLogs/generateCSV";
import { MAX_EXPORT_LIMIT } from "@server/routers/auditLogs";
import { DNS_BLOCK_CATEGORIES } from "@server/lib/dnsBlocklist/categories";
import type {
    DnsAnalyticsResponse,
    DnsLogFilterAttributes,
    DnsLogListRef,
    DnsQueryAction,
    DnsQueryLogRow,
    QueryDnsQueryLogsResponse
} from "@server/routers/dnsBlocking/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const isoToEpoch = (val: string) => Math.floor(new Date(val).getTime() / 1000);

const filterShape = {
    timeStart: z
        .string()
        .refine((val) => !isNaN(Date.parse(val)), {
            error: "timeStart must be a valid ISO date string"
        })
        .transform(isoToEpoch)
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
        .transform(isoToEpoch)
        .prefault(() => new Date().toISOString())
        .openapi({
            type: "string",
            format: "date-time",
            description: "End time as ISO date string (defaults to now)"
        }),
    userId: z.string().optional(),
    clientId: z.coerce.number<string>().int().positive().optional(),
    list: z
        .string()
        .max(64)
        .regex(/^(cat|custom):[a-z0-9]+$/)
        .optional()
        .openapi({
            description:
                'Only queries for domains on this list: "cat:<category>" or "custom:<listId>"'
        })
};

const analyticsQuerySchema = z.object(filterShape);

const logsQuerySchema = z.object({
    ...filterShape,
    action: z.enum(["allowed", "blocked"]).optional(),
    domain: z
        .string()
        .trim()
        .max(253)
        .optional()
        .transform((d) => d?.toLowerCase())
        .openapi({ description: "Only this domain" }),
    limit: z.coerce.number<string>().int().positive().max(1000).default(50),
    offset: z.coerce.number<string>().int().min(0).default(0)
});

type Filters = {
    orgId: string;
    timeStart: number;
    timeEnd: number;
    userId?: string;
    clientId?: number;
    list?: string;
    action?: DnsQueryAction;
    domain?: string;
};

const TOP_N = 10;

// Domains offered in the log's domain filter: the most queried ones in the time
// range. Others can still be typed in.
const DOMAIN_FILTER_LIMIT = 500;

function whereFor(f: Filters): SQL | undefined {
    const conditions = [
        eq(dnsQueryLog.orgId, f.orgId),
        gte(dnsQueryLog.timestamp, f.timeStart),
        lte(dnsQueryLog.timestamp, f.timeEnd)
    ];
    if (f.userId) conditions.push(eq(dnsQueryLog.userId, f.userId));
    if (f.clientId) conditions.push(eq(dnsQueryLog.clientId, f.clientId));
    if (f.action) conditions.push(eq(dnsQueryLog.action, f.action));
    if (f.domain) conditions.push(eq(dnsQueryLog.domain, f.domain));
    if (f.list) {
        // Driven by the (orgId, listKey, timestamp) index of the tags.
        conditions.push(
            inArray(
                dnsQueryLog.id,
                logsDb
                    .select({ id: dnsQueryLogLists.dnsQueryLogId })
                    .from(dnsQueryLogLists)
                    .where(
                        and(
                            eq(dnsQueryLogLists.orgId, f.orgId),
                            eq(dnsQueryLogLists.listKey, f.list),
                            gte(dnsQueryLogLists.timestamp, f.timeStart),
                            lte(dnsQueryLogLists.timestamp, f.timeEnd)
                        )
                    )
            )
        );
    }
    return and(...conditions);
}

/** The built-in categories and the org's custom lists, as filter options. */
async function listRefsForOrg(orgId: string): Promise<DnsLogListRef[]> {
    const custom = await primaryDb
        .select({
            dnsBlockListId: dnsBlockLists.dnsBlockListId,
            name: dnsBlockLists.name,
            listType: dnsBlockLists.listType
        })
        .from(dnsBlockLists)
        .where(eq(dnsBlockLists.orgId, orgId));
    return [
        ...DNS_BLOCK_CATEGORIES.map((category): DnsLogListRef => ({
            key: `cat:${category}`,
            category,
            name: null,
            listType: "block"
        })),
        ...custom
            .map((l): DnsLogListRef => ({
                key: `custom:${l.dnsBlockListId}`,
                category: null,
                name: l.name,
                listType: l.listType === "allow" ? "allow" : "block"
            }))
            .sort((a, b) => a.name!.localeCompare(b.name!))
    ];
}

/** List keys of each of these query log rows. */
async function listKeysForRows(ids: number[]): Promise<Map<number, string[]>> {
    const byId = new Map<number, string[]>();
    for (let i = 0; i < ids.length; i += 1000) {
        const rows = await logsDb
            .select({
                id: dnsQueryLogLists.dnsQueryLogId,
                listKey: dnsQueryLogLists.listKey
            })
            .from(dnsQueryLogLists)
            .where(
                inArray(dnsQueryLogLists.dnsQueryLogId, ids.slice(i, i + 1000))
            );
        for (const row of rows) {
            const keys = byId.get(row.id);
            if (keys) keys.push(row.listKey);
            else byId.set(row.id, [row.listKey]);
        }
    }
    return byId;
}

function parseRequest<T extends z.ZodTypeAny>(
    req: Request,
    querySchema: T
):
    | { ok: true; data: z.infer<T> & { orgId: string } }
    | { ok: false; error: string } {
    const parsedParams = paramsSchema.safeParse(req.params);
    if (!parsedParams.success) {
        return { ok: false, error: fromError(parsedParams.error).toString() };
    }
    const parsedQuery = querySchema.safeParse(req.query);
    if (!parsedQuery.success) {
        return { ok: false, error: fromError(parsedQuery.error).toString() };
    }
    return {
        ok: true,
        data: Object.assign({}, parsedQuery.data as z.infer<T>, {
            orgId: parsedParams.data.orgId
        })
    };
}

// User and device names live in the main database, which may differ from the
// logs one.
async function lookupNames(userIds: string[], clientIds: number[]) {
    const uniqueClients = [...new Set(clientIds)];
    const clientRows = uniqueClients.length
        ? await primaryDb
              .select({
                  clientId: clients.clientId,
                  name: clients.name,
                  niceId: clients.niceId
              })
              .from(clients)
              .where(inArray(clients.clientId, uniqueClients))
        : [];
    return {
        users: await getUserNames(userIds),
        clients: new Map(clientRows.map((c) => [c.clientId, c]))
    };
}

async function queryFilterAttributes(
    orgId: string,
    timeStart: number,
    timeEnd: number,
    includeDomains: boolean
): Promise<DnsLogFilterAttributes> {
    const where = whereFor({ orgId, timeStart, timeEnd });
    const domainRows = includeDomains
        ? await logsDb
              .select({ domain: dnsQueryLog.domain })
              .from(dnsQueryLog)
              .where(where)
              .groupBy(dnsQueryLog.domain)
              .orderBy(desc(sql`SUM(${dnsQueryLog.count})`))
              .limit(DOMAIN_FILTER_LIMIT)
        : [];
    const userRows = await logsDb
        .selectDistinct({ userId: dnsQueryLog.userId })
        .from(dnsQueryLog)
        .where(where);
    const clientRows = await logsDb
        .selectDistinct({ clientId: dnsQueryLog.clientId })
        .from(dnsQueryLog)
        .where(where);

    const userIds = userRows
        .map((r) => r.userId)
        .filter((id): id is string => id !== null);
    const clientIds = clientRows
        .map((r) => r.clientId)
        .filter((id): id is number => id !== null);
    const names = await lookupNames(userIds, clientIds);

    return {
        domains: domainRows.map((r) => r.domain),
        lists: await listRefsForOrg(orgId),
        users: userIds
            .map((id) => {
                const user = names.users.get(id);
                return {
                    id,
                    email: user?.email ?? null,
                    displayName: user?.displayName ?? null
                };
            })
            .sort((a, b) =>
                (a.displayName ?? a.id).localeCompare(b.displayName ?? b.id)
            ),
        clients: clientIds
            .filter((id) => names.clients.has(id))
            .map((id) => ({ id, name: names.clients.get(id)!.name }))
            .sort((a, b) => a.name.localeCompare(b.name))
    };
}

function selectLogRows(f: Filters) {
    return logsDb
        .select({
            id: dnsQueryLog.id,
            orgId: dnsQueryLog.orgId,
            timestamp: dnsQueryLog.timestamp,
            domain: dnsQueryLog.domain,
            action: dnsQueryLog.action,
            count: dnsQueryLog.count,
            userId: dnsQueryLog.userId,
            clientId: dnsQueryLog.clientId
        })
        .from(dnsQueryLog)
        .where(whereFor(f))
        .orderBy(desc(dnsQueryLog.timestamp), desc(dnsQueryLog.id));
}

async function countLogRows(f: Filters): Promise<number> {
    const [row] = await logsDb
        .select({ count: count() })
        .from(dnsQueryLog)
        .where(whereFor(f));
    return row?.count ?? 0;
}

async function enrichLogRows(
    rows: Awaited<ReturnType<ReturnType<typeof selectLogRows>["limit"]>>
): Promise<DnsQueryLogRow[]> {
    const names = await lookupNames(
        rows.map((r) => r.userId).filter((id): id is string => id !== null),
        rows.map((r) => r.clientId).filter((id): id is number => id !== null)
    );
    const lists = await listKeysForRows(rows.map((r) => r.id));
    return rows.map((r) => {
        const client =
            r.clientId !== null ? names.clients.get(r.clientId) : undefined;
        const user = r.userId ? names.users.get(r.userId) : undefined;
        return {
            ...r,
            action: r.action === "allowed" ? "allowed" : "blocked",
            userEmail: user?.email ?? null,
            userDisplayName: user?.displayName ?? null,
            clientName: client?.name ?? null,
            clientNiceId: client?.niceId ?? null,
            lists: lists.get(r.id) ?? []
        };
    });
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/dns",
    description:
        "Query the DNS query log for an organization: lookups made on devices, allowed and blocked, counted per domain and reporting interval.",
    tags: [OpenAPITags.Logs],
    request: { params: paramsSchema, query: logsQuerySchema },
    responses: { 200: { description: "Successful response" } }
});

export async function queryDnsQueryLogs(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = parseRequest(req, logsQuerySchema);
        if (!parsed.ok) {
            return next(createHttpError(HttpCode.BAD_REQUEST, parsed.error));
        }
        const f = parsed.data;

        const rows = await selectLogRows(f).limit(f.limit).offset(f.offset);
        const log = await enrichLogRows(rows);
        const total = await countLogRows(f);
        const filterAttributes = await queryFilterAttributes(
            f.orgId,
            f.timeStart,
            f.timeEnd,
            true
        );

        return response<QueryDnsQueryLogsResponse>(res, {
            data: {
                log,
                pagination: { total, limit: f.limit, offset: f.offset },
                filterAttributes
            },
            success: true,
            error: false,
            message: "DNS query logs retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/dns/export",
    description: "Export the DNS query log for an organization as CSV",
    tags: [OpenAPITags.Logs],
    request: { params: paramsSchema, query: logsQuerySchema },
    responses: createCsvResponses("The DNS query log as a CSV file.")
});

export async function exportDnsQueryLogs(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = parseRequest(req, logsQuerySchema);
        if (!parsed.ok) {
            return next(createHttpError(HttpCode.BAD_REQUEST, parsed.error));
        }
        const f = parsed.data;

        const total = await countLogRows(f);
        if (total > MAX_EXPORT_LIMIT) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Export limit exceeded. Your selection contains ${total} rows, but the maximum is ${MAX_EXPORT_LIMIT} rows. Please select a shorter time range to reduce the data.`
                )
            );
        }

        const rows = await selectLogRows(f).limit(MAX_EXPORT_LIMIT);
        const log = await enrichLogRows(rows);
        const listNames = new Map(
            (await listRefsForOrg(f.orgId)).map((l) => [
                l.key,
                l.name ?? l.category ?? l.key
            ])
        );
        const csvData = generateCSV(
            log.map((r) => ({
                timestamp: new Date(r.timestamp * 1000).toISOString(),
                domain: r.domain,
                action: r.action,
                count: r.count,
                userId: r.userId,
                userEmail: r.userEmail,
                clientId: r.clientId,
                clientName: r.clientName,
                lists: r.lists.map((k) => listNames.get(k) ?? k).join("; "),
                userDisplayName: r.userDisplayName
            }))
        );

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="dns-query-logs-${f.orgId}-${Date.now()}.csv"`
        );
        return res.send(csvData);
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/dns/analytics",
    description:
        "Analytics for DNS queries in an organization, allowed and blocked.",
    tags: [OpenAPITags.Logs],
    request: { params: paramsSchema, query: analyticsQuerySchema },
    responses: { 200: { description: "Successful response" } }
});

export async function queryDnsAnalytics(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = parseRequest(req, analyticsQuerySchema);
        if (!parsed.ok) {
            return next(createHttpError(HttpCode.BAD_REQUEST, parsed.error));
        }
        const f = parsed.data;
        const where = whereFor(f);

        const total = sql<number>`COALESCE(SUM(${dnsQueryLog.count}), 0)`;
        const blocked = sql<number>`COALESCE(SUM(CASE WHEN ${dnsQueryLog.action} = 'blocked' THEN ${dnsQueryLog.count} ELSE 0 END), 0)`;
        const allowed = sql<number>`COALESCE(SUM(CASE WHEN ${dnsQueryLog.action} = 'allowed' THEN ${dnsQueryLog.count} ELSE 0 END), 0)`;

        const [totals] = await logsDb
            .select({
                total: total.mapWith(Number),
                blocked: blocked.mapWith(Number),
                uniqueDomains:
                    sql<number>`COUNT(DISTINCT ${dnsQueryLog.domain})`.mapWith(
                        Number
                    ),
                activeClients:
                    sql<number>`COUNT(DISTINCT ${dnsQueryLog.clientId})`.mapWith(
                        Number
                    )
            })
            .from(dnsQueryLog)
            .where(where);

        const topDomains = (action: DnsQueryAction) =>
            logsDb
                .select({
                    domain: dnsQueryLog.domain,
                    count: sql<number>`SUM(${dnsQueryLog.count})`
                        .mapWith(Number)
                        .as("total_count")
                })
                .from(dnsQueryLog)
                .where(and(where, eq(dnsQueryLog.action, action)))
                .groupBy(dnsQueryLog.domain)
                .orderBy(desc(sql`total_count`))
                .limit(TOP_N);

        const topAllowedDomains = await topDomains("allowed");
        const topBlockedDomains = await topDomains("blocked");

        const topUserRows = await logsDb
            .select({
                userId: dnsQueryLog.userId,
                total: total.mapWith(Number).as("total_count"),
                blocked: blocked.mapWith(Number).as("blocked_count")
            })
            .from(dnsQueryLog)
            .where(and(where, sql`${dnsQueryLog.userId} IS NOT NULL`))
            .groupBy(dnsQueryLog.userId)
            .orderBy(desc(sql`total_count`))
            .limit(TOP_N);

        const dayBucket =
            driver === "pg"
                ? sql<string>`TO_CHAR(TO_TIMESTAMP(${dnsQueryLog.timestamp}) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
                : sql<string>`DATE(${dnsQueryLog.timestamp}, 'unixepoch')`;

        const perDay = await logsDb
            .select({
                day: dayBucket.as("day"),
                allowed: allowed.mapWith(Number).as("allowed_count"),
                blocked: blocked.mapWith(Number).as("blocked_count")
            })
            .from(dnsQueryLog)
            .where(where)
            .groupBy(dayBucket)
            .orderBy(dayBucket);

        const topListRows = await logsDb
            .select({
                key: dnsQueryLogLists.listKey,
                total: total.mapWith(Number).as("total_count"),
                blocked: blocked.mapWith(Number).as("blocked_count")
            })
            .from(dnsQueryLogLists)
            .innerJoin(
                dnsQueryLog,
                eq(dnsQueryLog.id, dnsQueryLogLists.dnsQueryLogId)
            )
            .where(
                and(
                    where,
                    eq(dnsQueryLogLists.orgId, f.orgId),
                    gte(dnsQueryLogLists.timestamp, f.timeStart),
                    lte(dnsQueryLogLists.timestamp, f.timeEnd)
                )
            )
            .groupBy(dnsQueryLogLists.listKey)
            .orderBy(desc(sql`total_count`))
            .limit(TOP_N);

        const names = await lookupNames(
            topUserRows
                .map((r) => r.userId)
                .filter((id): id is string => id !== null),
            []
        );
        const filterAttributes = await queryFilterAttributes(
            f.orgId,
            f.timeStart,
            f.timeEnd,
            false
        );

        return response<DnsAnalyticsResponse>(res, {
            data: {
                totalQueries: totals?.total ?? 0,
                blockedQueries: totals?.blocked ?? 0,
                uniqueDomains: totals?.uniqueDomains ?? 0,
                activeClients: totals?.activeClients ?? 0,
                topAllowedDomains,
                topBlockedDomains,
                topUsers: topUserRows
                    .filter((r) => r.userId !== null)
                    .map((r) => ({
                        userId: r.userId!,
                        email: names.users.get(r.userId!)?.email ?? null,
                        displayName:
                            names.users.get(r.userId!)?.displayName ?? null,
                        total: r.total,
                        blocked: r.blocked
                    })),
                topLists: topListRows.map((r) => ({
                    key: r.key,
                    total: r.total,
                    blocked: r.blocked
                })),
                timeSeries: perDay.map((d) => ({
                    day: String(d.day),
                    allowed: Number(d.allowed),
                    blocked: Number(d.blocked)
                })),
                filterAttributes
            },
            success: true,
            error: false,
            message: "DNS analytics retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

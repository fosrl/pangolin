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
import { aiGovernanceLog, clients, logsDb, primaryDb, users } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createCsvResponses } from "@server/lib/openapi/createApiResponseSchema";
import { and, count, desc, eq, gte, inArray, lte, type SQL } from "drizzle-orm";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { generateCSV } from "@server/routers/auditLogs/generateCSV";
import { MAX_EXPORT_LIMIT } from "@server/routers/auditLogs";
import { getAiApp } from "@app/lib/aiAppCatalog";
import {
    AI_GOVERNANCE_LOG_ACTIONS,
    type AiGovernanceLogAction,
    type AiGovernanceLogRow,
    type QueryAiGovernanceLogsResponse
} from "@server/routers/aiGovernance/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const isoToEpoch = (val: string) => Math.floor(new Date(val).getTime() / 1000);

const querySchema = z.object({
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
    appId: z.string().max(64).optional(),
    action: z
        .enum(AI_GOVERNANCE_LOG_ACTIONS as [string, ...string[]])
        .optional(),
    limit: z.coerce.number<string>().int().positive().max(1000).default(50),
    offset: z.coerce.number<string>().int().min(0).default(0)
});

type Filters = z.infer<typeof querySchema> & { orgId: string };

function parseRequest(
    req: Request
): { ok: true; data: Filters } | { ok: false; error: string } {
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
        data: { ...parsedQuery.data, orgId: parsedParams.data.orgId }
    };
}

function whereFor(f: Filters): SQL | undefined {
    const conditions = [
        eq(aiGovernanceLog.orgId, f.orgId),
        gte(aiGovernanceLog.timestamp, f.timeStart),
        lte(aiGovernanceLog.timestamp, f.timeEnd)
    ];
    if (f.userId) conditions.push(eq(aiGovernanceLog.userId, f.userId));
    if (f.clientId) conditions.push(eq(aiGovernanceLog.clientId, f.clientId));
    if (f.appId) conditions.push(eq(aiGovernanceLog.appId, f.appId));
    if (f.action) conditions.push(eq(aiGovernanceLog.action, f.action));
    return and(...conditions);
}

function selectRows(f: Filters) {
    return logsDb
        .select()
        .from(aiGovernanceLog)
        .where(whereFor(f))
        .orderBy(desc(aiGovernanceLog.timestamp), desc(aiGovernanceLog.id));
}

async function countRows(f: Filters): Promise<number> {
    const [row] = await logsDb
        .select({ count: count() })
        .from(aiGovernanceLog)
        .where(whereFor(f));
    return row?.count ?? 0;
}

function parseRules(value: string | null): string[] {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed)
            ? parsed.filter((r): r is string => typeof r === "string")
            : [];
    } catch {
        return [];
    }
}

// Users and devices live in the main database, which may differ from the logs
// one.
async function enrich(
    rows: Awaited<ReturnType<typeof selectRows>>
): Promise<AiGovernanceLogRow[]> {
    const userIds = [
        ...new Set(rows.map((r) => r.userId).filter((v): v is string => !!v))
    ];
    const clientIds = [
        ...new Set(
            rows.map((r) => r.clientId).filter((v): v is number => v != null)
        )
    ];
    const userRows = userIds.length
        ? await primaryDb
              .select({
                  userId: users.userId,
                  email: users.email,
                  name: users.name
              })
              .from(users)
              .where(inArray(users.userId, userIds))
        : [];
    const clientRows = clientIds.length
        ? await primaryDb
              .select({ clientId: clients.clientId, name: clients.name })
              .from(clients)
              .where(inArray(clients.clientId, clientIds))
        : [];
    const userMap = new Map(userRows.map((u) => [u.userId, u]));
    const clientMap = new Map(clientRows.map((c) => [c.clientId, c.name]));

    return rows.map((r) => {
        const user = r.userId ? userMap.get(r.userId) : undefined;
        return {
            id: r.id,
            timestamp: r.timestamp,
            appId: r.appId,
            action: r.action as AiGovernanceLogAction,
            rules: parseRules(r.rules),
            host: r.host,
            count: r.count,
            clientId: r.clientId,
            clientName:
                r.clientId != null ? (clientMap.get(r.clientId) ?? null) : null,
            userId: r.userId,
            userEmail: user?.email ?? null,
            userName: user?.name ?? null
        };
    });
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/ai-governance",
    description:
        "Query the AI app governance log for an organization: requests from governed AI apps on devices, with what was done to them (allowed, blocked, redacted, detected, pending approval, sent to the gateway) and which rules matched.",
    tags: [OpenAPITags.Logs],
    request: { params: paramsSchema, query: querySchema },
    responses: { 200: { description: "Successful response" } }
});

export async function queryAiGovernanceLogs(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = parseRequest(req);
        if (!parsed.ok) {
            return next(createHttpError(HttpCode.BAD_REQUEST, parsed.error));
        }
        const f = parsed.data;

        const rows = await selectRows(f).limit(f.limit).offset(f.offset);
        const log = await enrich(rows);
        const total = await countRows(f);

        return response<QueryAiGovernanceLogsResponse>(res, {
            data: {
                log,
                pagination: { total, limit: f.limit, offset: f.offset }
            },
            success: true,
            error: false,
            message: "AI governance logs retrieved successfully",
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
    path: "/org/{orgId}/logs/ai-governance/export",
    description: "Export the AI app governance log for an organization as CSV",
    tags: [OpenAPITags.Logs],
    request: { params: paramsSchema, query: querySchema },
    responses: createCsvResponses("The AI governance log as a CSV file.")
});

export async function exportAiGovernanceLogs(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = parseRequest(req);
        if (!parsed.ok) {
            return next(createHttpError(HttpCode.BAD_REQUEST, parsed.error));
        }
        const f = parsed.data;

        const total = await countRows(f);
        if (total > MAX_EXPORT_LIMIT) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Export limit exceeded. Your selection contains ${total} rows, but the maximum is ${MAX_EXPORT_LIMIT} rows. Please select a shorter time range to reduce the data.`
                )
            );
        }

        const log = await enrich(await selectRows(f).limit(MAX_EXPORT_LIMIT));
        const csvData = generateCSV(
            log.map((r) => ({
                timestamp: new Date(r.timestamp * 1000).toISOString(),
                app: getAiApp(r.appId)?.name ?? r.appId,
                action: r.action,
                rules: r.rules.join("; "),
                host: r.host,
                count: r.count,
                userId: r.userId,
                userEmail: r.userEmail,
                clientId: r.clientId,
                clientName: r.clientName
            }))
        );

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="ai-governance-logs-${f.orgId}-${Date.now()}.csv"`
        );
        return res.send(csvData);
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

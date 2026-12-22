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
    aiGovernanceLog,
    clients,
    logsDb,
    primaryDb,
    resources,
    siteResources,
    users,
    virtualApiKeys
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
    isNotNull,
    isNull,
    lte,
    or,
    type SQL
} from "drizzle-orm";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { generateCSV } from "@server/routers/auditLogs/generateCSV";
import { MAX_EXPORT_LIMIT } from "@server/routers/auditLogs";
import { getAiApp } from "@app/lib/aiAppCatalog";
import { formatVirtualApiKeyPreview } from "@app/lib/virtualApiKeyFormat";
import {
    AI_GOVERNANCE_LOG_ACTIONS,
    AI_GOVERNANCE_LOG_NO_APP,
    type AiGovernanceLogAction,
    type AiGovernanceLogFilterAttributes,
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
    appId: z.string().max(64).optional().openapi({
        description:
            'An AI app id, or "none" for requests through the AI gateway'
    }),
    actor: z
        .string()
        .regex(/^(user:.+|virtualApiKey:.+|client:\d{1,10})$/)
        .optional()
        .openapi({
            description:
                'Who made the request: "user:<id>", "virtualApiKey:<id>" or "client:<id>" (a machine client)'
        }),
    resource: z
        .string()
        .regex(/^(public|private):\d{1,10}$/)
        .optional()
        .openapi({
            description:
                'The AI gateway resource: "public:<id>" or "private:<id>"'
        }),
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

/** Splits a "type:id" filter value. */
function splitOnce(value: string): [string, string] {
    const at = value.indexOf(":");
    return [value.slice(0, at), value.slice(at + 1)];
}

function whereFor(f: Filters): SQL | undefined {
    const conditions = [
        eq(aiGovernanceLog.orgId, f.orgId),
        gte(aiGovernanceLog.timestamp, f.timeStart),
        lte(aiGovernanceLog.timestamp, f.timeEnd)
    ];
    if (f.userId) conditions.push(eq(aiGovernanceLog.userId, f.userId));
    if (f.clientId) conditions.push(eq(aiGovernanceLog.clientId, f.clientId));
    if (f.appId === AI_GOVERNANCE_LOG_NO_APP) {
        conditions.push(isNull(aiGovernanceLog.appId));
    } else if (f.appId) {
        conditions.push(eq(aiGovernanceLog.appId, f.appId));
    }
    if (f.actor) {
        const [type, id] = splitOnce(f.actor);
        if (type === "user") {
            conditions.push(eq(aiGovernanceLog.userId, id));
        } else if (type === "virtualApiKey") {
            conditions.push(eq(aiGovernanceLog.virtualApiKeyId, id));
        } else {
            conditions.push(
                eq(aiGovernanceLog.clientId, Number(id)),
                isNull(aiGovernanceLog.userId)
            );
        }
    }
    if (f.resource) {
        const [type, id] = splitOnce(f.resource);
        conditions.push(
            eq(
                type === "public"
                    ? aiGovernanceLog.resourceId
                    : aiGovernanceLog.siteResourceId,
                Number(id)
            )
        );
    }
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

type NamedResource = { name: string; niceId: string };

type LogNames = {
    users: Map<string, { email: string | null; name: string | null }>;
    clients: Map<number, string>;
    keys: Map<string, { kind: string; name: string | null; preview: string }>;
    resources: Map<number, NamedResource>;
    siteResources: Map<number, NamedResource>;
};

/** The ids in a log row that have names in the main database. */
type LogIds = {
    userId?: string | null;
    clientId?: number | null;
    virtualApiKeyId?: string | null;
    resourceId?: number | null;
    siteResourceId?: number | null;
};

function uniqueIds<T extends string | number>(
    values: (T | null | undefined)[]
): T[] {
    return [...new Set(values.filter((v): v is T => v != null))];
}

// Users, devices, keys and resources live in the main database, which may
// differ from the logs one.
async function loadNames(rows: LogIds[]): Promise<LogNames> {
    const userIds = uniqueIds(rows.map((r) => r.userId));
    const clientIds = uniqueIds(rows.map((r) => r.clientId));
    const keyIds = uniqueIds(rows.map((r) => r.virtualApiKeyId));
    const resourceIds = uniqueIds(rows.map((r) => r.resourceId));
    const siteResourceIds = uniqueIds(rows.map((r) => r.siteResourceId));

    const [userRows, clientRows, keyRows, resourceRows, siteResourceRows] =
        await Promise.all([
            userIds.length
                ? primaryDb
                      .select({
                          userId: users.userId,
                          email: users.email,
                          name: users.name
                      })
                      .from(users)
                      .where(inArray(users.userId, userIds))
                : [],
            clientIds.length
                ? primaryDb
                      .select({
                          clientId: clients.clientId,
                          name: clients.name
                      })
                      .from(clients)
                      .where(inArray(clients.clientId, clientIds))
                : [],
            keyIds.length
                ? primaryDb
                      .select({
                          id: virtualApiKeys.virtualApiKeyId,
                          kind: virtualApiKeys.kind,
                          name: virtualApiKeys.name,
                          lastChars: virtualApiKeys.lastChars
                      })
                      .from(virtualApiKeys)
                      .where(inArray(virtualApiKeys.virtualApiKeyId, keyIds))
                : [],
            resourceIds.length
                ? primaryDb
                      .select({
                          id: resources.resourceId,
                          name: resources.name,
                          niceId: resources.niceId
                      })
                      .from(resources)
                      .where(inArray(resources.resourceId, resourceIds))
                : [],
            siteResourceIds.length
                ? primaryDb
                      .select({
                          id: siteResources.siteResourceId,
                          name: siteResources.name,
                          niceId: siteResources.niceId
                      })
                      .from(siteResources)
                      .where(
                          inArray(siteResources.siteResourceId, siteResourceIds)
                      )
                : []
        ]);

    return {
        users: new Map(userRows.map((u) => [u.userId, u])),
        clients: new Map(clientRows.map((c) => [c.clientId, c.name])),
        keys: new Map(
            keyRows.map((k) => [
                k.id,
                {
                    kind: k.kind,
                    name: k.name,
                    preview: formatVirtualApiKeyPreview(k.id, k.lastChars)
                }
            ])
        ),
        resources: new Map(resourceRows.map((r) => [r.id, r])),
        siteResources: new Map(siteResourceRows.map((r) => [r.id, r]))
    };
}

/**
 * Who made a request. A manual key is its own actor, even when it's
 * associated with a user. A user's personal key stands for the user, and a
 * client only for itself when it has no user.
 */
function actorOf(
    row: LogIds,
    names: LogNames
): Pick<AiGovernanceLogRow, "actorType" | "actor" | "actorId"> {
    if (row.virtualApiKeyId) {
        const key = names.keys.get(row.virtualApiKeyId);
        if (key?.kind === "manual" || !row.userId) {
            return {
                actorType: "virtualApiKey",
                actor: key?.name || key?.preview || row.virtualApiKeyId,
                actorId: row.virtualApiKeyId
            };
        }
    }
    if (row.userId) {
        const user = names.users.get(row.userId);
        return {
            actorType: "user",
            actor: user?.email || user?.name || row.userId,
            actorId: row.userId
        };
    }
    if (row.clientId != null) {
        return {
            actorType: "client",
            actor: names.clients.get(row.clientId) ?? String(row.clientId),
            actorId: String(row.clientId)
        };
    }
    return { actorType: null, actor: null, actorId: null };
}

async function enrich(
    rows: Awaited<ReturnType<typeof selectRows>>
): Promise<AiGovernanceLogRow[]> {
    const names = await loadNames(rows);

    return rows.map((r) => {
        const user = r.userId ? names.users.get(r.userId) : undefined;
        const resource =
            r.resourceId != null
                ? names.resources.get(r.resourceId)
                : r.siteResourceId != null
                  ? names.siteResources.get(r.siteResourceId)
                  : undefined;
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
                r.clientId != null
                    ? (names.clients.get(r.clientId) ?? null)
                    : null,
            userId: r.userId,
            userEmail: user?.email ?? null,
            userName: user?.name ?? null,
            ...actorOf(r, names),
            virtualApiKeyId: r.virtualApiKeyId,
            resourceId: r.resourceId ?? r.siteResourceId,
            resourceType:
                r.resourceId != null
                    ? "public"
                    : r.siteResourceId != null
                      ? "private"
                      : null,
            resourceName: resource?.name ?? null,
            resourceNiceId: resource?.niceId ?? null
        };
    });
}

const MAX_FILTER_OPTIONS = 500;

/** The actors and resources in the time range, for the column filters. */
async function filterAttributes(
    f: Filters
): Promise<AiGovernanceLogFilterAttributes> {
    const inRange = and(
        eq(aiGovernanceLog.orgId, f.orgId),
        gte(aiGovernanceLog.timestamp, f.timeStart),
        lte(aiGovernanceLog.timestamp, f.timeEnd)
    );
    const [userRows, keyRows, clientRows, resourceRows] = await Promise.all([
        logsDb
            .selectDistinct({ userId: aiGovernanceLog.userId })
            .from(aiGovernanceLog)
            .where(and(inRange, isNotNull(aiGovernanceLog.userId)))
            .limit(MAX_FILTER_OPTIONS),
        logsDb
            .selectDistinct({
                virtualApiKeyId: aiGovernanceLog.virtualApiKeyId
            })
            .from(aiGovernanceLog)
            .where(and(inRange, isNotNull(aiGovernanceLog.virtualApiKeyId)))
            .limit(MAX_FILTER_OPTIONS),
        logsDb
            .selectDistinct({ clientId: aiGovernanceLog.clientId })
            .from(aiGovernanceLog)
            .where(
                and(
                    inRange,
                    isNotNull(aiGovernanceLog.clientId),
                    isNull(aiGovernanceLog.userId)
                )
            )
            .limit(MAX_FILTER_OPTIONS),
        logsDb
            .selectDistinct({
                resourceId: aiGovernanceLog.resourceId,
                siteResourceId: aiGovernanceLog.siteResourceId
            })
            .from(aiGovernanceLog)
            .where(
                and(
                    inRange,
                    or(
                        isNotNull(aiGovernanceLog.resourceId),
                        isNotNull(aiGovernanceLog.siteResourceId)
                    )
                )
            )
            .limit(MAX_FILTER_OPTIONS)
    ]);
    const names = await loadNames([
        ...userRows,
        ...keyRows,
        ...clientRows,
        ...resourceRows
    ]);

    // A personal key's requests are under its user.
    const manualKeyRows = keyRows.filter(
        (r) => names.keys.get(r.virtualApiKeyId!)?.kind !== "user"
    );
    const actors = [...userRows, ...manualKeyRows, ...clientRows].map((r) => {
        const { actorType, actor, actorId } = actorOf(r, names);
        return {
            value: `${actorType}:${actorId}`,
            type: actorType!,
            label: actor!
        };
    });
    const resourceOptions = resourceRows.map((r) =>
        r.resourceId != null
            ? {
                  value: `public:${r.resourceId}`,
                  label:
                      names.resources.get(r.resourceId)?.name ??
                      String(r.resourceId)
              }
            : {
                  value: `private:${r.siteResourceId}`,
                  label:
                      names.siteResources.get(r.siteResourceId!)?.name ??
                      String(r.siteResourceId)
              }
    );
    const byLabel = (a: { label: string }, b: { label: string }) =>
        a.label.localeCompare(b.label);
    return {
        actors: actors.sort(byLabel),
        resources: resourceOptions.sort(byLabel)
    };
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/logs/ai-governance",
    description:
        "Query the AI governance log for an organization: requests from governed AI apps on devices and requests through the AI gateway that matched a guardrail, with what was done to them (allowed, blocked, redacted, detected, pending approval, sent to the gateway), which rules matched and who made them.",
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
        const [log, total, attributes] = await Promise.all([
            enrich(rows),
            countRows(f),
            filterAttributes(f)
        ]);

        return response<QueryAiGovernanceLogsResponse>(res, {
            data: {
                log,
                filterAttributes: attributes,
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
    description: "Export the AI governance log for an organization as CSV",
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
                app: r.appId ? (getAiApp(r.appId)?.name ?? r.appId) : null,
                action: r.action,
                rules: r.rules.join("; "),
                host: r.host,
                count: r.count,
                resource: r.resourceName,
                resourceId: r.resourceId,
                resourceType: r.resourceType,
                actorType: r.actorType,
                actor: r.actor,
                actorId: r.actorId,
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

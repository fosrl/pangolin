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
import { db } from "@server/db";
import {
    alertRules,
    alertSites,
    alertHealthChecks,
    alertResources,
    alertLabels
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import {
    LimitOffsetPaginationSchema,
    PaginationSchema
} from "@server/lib/openapi/pagination";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { and, asc, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { ListAlertRulesResponse } from "@server/routers/alertRule/types";
import {
    getAlertRuleIdsForLabels,
    getAlertSourceLabelIds
} from "#private/lib/alerts/sourceLabels";
import {
    AlertEventTypeSchema,
    ListAlertRulesResponseDataSchema
} from "@server/routers/alertRule/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const querySchema = z.strictObject({
    limit: z
        .string()
        .optional()
        .default("1000")
        .transform(Number)
        .pipe(z.number().int().nonnegative()),
    offset: z
        .string()
        .optional()
        .default("0")
        .transform(Number)
        .pipe(z.number().int().nonnegative()),
    query: z.string().optional(),
    siteId: z
        .string()
        .optional()
        .transform((v) => (v !== undefined ? Number(v) : undefined))
        .pipe(z.number().int().positive().optional()),
    resourceId: z
        .string()
        .optional()
        .transform((v) => (v !== undefined ? Number(v) : undefined))
        .pipe(z.number().int().positive().optional()),
    healthCheckId: z
        .string()
        .optional()
        .transform((v) => (v !== undefined ? Number(v) : undefined))
        .pipe(z.number().int().positive().optional()),
    eventType: AlertEventTypeSchema.optional(),
    sort_by: z.enum(["name", "last_triggered_at"]).optional(),
    order: z.enum(["asc", "desc"]).optional().default("asc"),
    enabled: z.enum(["true", "false"]).optional()
});

const SITE_ALERT_EVENT_TYPES = [
    "site_online",
    "site_offline",
    "site_toggle"
] as const;

const RESOURCE_ALERT_EVENT_TYPES = [
    "resource_healthy",
    "resource_unhealthy",
    "resource_degraded",
    "resource_toggle"
] as const;

const HEALTH_CHECK_ALERT_EVENT_TYPES = [
    "health_check_healthy",
    "health_check_unhealthy",
    "health_check_toggle"
] as const;

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/alert-rules",
    description: "List all alert rules for a specific organization.",
    tags: [OpenAPITags.AlertRule],
    request: {
        query: querySchema,
        params: paramsSchema
    },
    responses: createApiSuccessResponses(ListAlertRulesResponseDataSchema)
});

export async function listAlertRules(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }
        const { orgId } = parsedParams.data;

        const parsedQuery = querySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }
        const {
            limit,
            offset,
            query,
            siteId,
            resourceId,
            healthCheckId,
            eventType: eventTypeFilter,
            sort_by,
            order,
            enabled: enabledFilter
        } = parsedQuery.data;

        const explicitSiteRuleIds: number[] =
            siteId !== undefined
                ? (
                      await db
                          .select({ alertRuleId: alertSites.alertRuleId })
                          .from(alertSites)
                          .where(eq(alertSites.siteId, siteId))
                  ).map((r) => r.alertRuleId)
                : [];

        const explicitResourceRuleIds: number[] =
            resourceId !== undefined
                ? (
                      await db
                          .select({
                              alertRuleId: alertResources.alertRuleId
                          })
                          .from(alertResources)
                          .where(eq(alertResources.resourceId, resourceId))
                  ).map((r) => r.alertRuleId)
                : [];

        const explicitHealthCheckRuleIds: number[] =
            healthCheckId !== undefined
                ? (
                      await db
                          .select({
                              alertRuleId: alertHealthChecks.alertRuleId
                          })
                          .from(alertHealthChecks)
                          .where(
                              eq(alertHealthChecks.healthCheckId, healthCheckId)
                          )
                  ).map((r) => r.alertRuleId)
                : [];

        // Rules that target the filtered source through one of its labels
        const labelRuleIdsFor = async (
            source: Parameters<typeof getAlertSourceLabelIds>[0]
        ) => getAlertRuleIdsForLabels(await getAlertSourceLabelIds(source));

        const [
            labelSiteRuleIds,
            labelResourceRuleIds,
            labelHealthCheckRuleIds
        ] = await Promise.all([
            siteId !== undefined ? labelRuleIdsFor({ siteId }) : [],
            resourceId !== undefined ? labelRuleIdsFor({ resourceId }) : [],
            healthCheckId !== undefined
                ? labelRuleIdsFor({ healthCheckId })
                : []
        ]);

        const labelScopeClause = (
            ruleIds: number[],
            eventTypes: readonly (typeof alertRules.$inferSelect)["eventType"][]
        ) =>
            ruleIds.length > 0
                ? and(
                      inArray(alertRules.eventType, [...eventTypes]),
                      inArray(alertRules.alertRuleId, ruleIds)
                  )
                : undefined;

        const allSitesWildcardClause = and(
            eq(alertRules.allSites, true),
            inArray(alertRules.eventType, SITE_ALERT_EVENT_TYPES)
        );

        const siteScopeClause =
            siteId !== undefined
                ? or(
                      allSitesWildcardClause,
                      explicitSiteRuleIds.length > 0
                          ? inArray(alertRules.alertRuleId, explicitSiteRuleIds)
                          : undefined,
                      labelScopeClause(labelSiteRuleIds, SITE_ALERT_EVENT_TYPES)
                  )
                : undefined;

        const allResourcesWildcardClause = and(
            eq(alertRules.allResources, true),
            inArray(alertRules.eventType, RESOURCE_ALERT_EVENT_TYPES)
        );

        const resourceScopeClause =
            resourceId !== undefined
                ? or(
                      allResourcesWildcardClause,
                      explicitResourceRuleIds.length > 0
                          ? inArray(
                                alertRules.alertRuleId,
                                explicitResourceRuleIds
                            )
                          : undefined,
                      labelScopeClause(
                          labelResourceRuleIds,
                          RESOURCE_ALERT_EVENT_TYPES
                      )
                  )
                : undefined;

        const allHealthChecksWildcardClause = and(
            eq(alertRules.allHealthChecks, true),
            inArray(alertRules.eventType, HEALTH_CHECK_ALERT_EVENT_TYPES)
        );

        const healthCheckScopeClause =
            healthCheckId !== undefined
                ? or(
                      allHealthChecksWildcardClause,
                      explicitHealthCheckRuleIds.length > 0
                          ? inArray(
                                alertRules.alertRuleId,
                                explicitHealthCheckRuleIds
                            )
                          : undefined,
                      labelScopeClause(
                          labelHealthCheckRuleIds,
                          HEALTH_CHECK_ALERT_EVENT_TYPES
                      )
                  )
                : undefined;

        const whereClause = and(
            eq(alertRules.orgId, orgId),
            query
                ? like(
                      sql`LOWER(${alertRules.name})`,
                      `%${query.toLowerCase()}%`
                  )
                : undefined,
            siteScopeClause,
            resourceScopeClause,
            healthCheckScopeClause,
            eventTypeFilter !== undefined
                ? eq(alertRules.eventType, eventTypeFilter)
                : undefined,
            enabledFilter !== undefined
                ? eq(alertRules.enabled, enabledFilter === "true")
                : undefined
        );

        const orderByClause =
            sort_by === "name"
                ? order === "asc"
                    ? asc(alertRules.name)
                    : desc(alertRules.name)
                : sort_by === "last_triggered_at"
                  ? order === "asc"
                      ? sql`${alertRules.lastTriggeredAt} ASC NULLS FIRST`
                      : sql`${alertRules.lastTriggeredAt} DESC NULLS LAST`
                  : sql`${alertRules.createdAt} DESC`;

        const list = await db
            .select()
            .from(alertRules)
            .where(whereClause)
            .orderBy(orderByClause)
            .limit(limit)
            .offset(offset);

        const [{ count }] = await db
            .select({ count: sql<number>`count(*)` })
            .from(alertRules)
            .where(whereClause);

        // Batch-fetch site and health-check associations for all returned rules
        // in two queries rather than N+1 individual lookups.
        const ruleIds = list.map((r) => r.alertRuleId);

        const siteRows =
            ruleIds.length > 0
                ? await db
                      .select()
                      .from(alertSites)
                      .where(inArray(alertSites.alertRuleId, ruleIds))
                : [];

        const healthCheckRows =
            ruleIds.length > 0
                ? await db
                      .select()
                      .from(alertHealthChecks)
                      .where(inArray(alertHealthChecks.alertRuleId, ruleIds))
                : [];

        const resourceRows =
            ruleIds.length > 0
                ? await db
                      .select()
                      .from(alertResources)
                      .where(inArray(alertResources.alertRuleId, ruleIds))
                : [];

        const labelRows =
            ruleIds.length > 0
                ? await db
                      .select()
                      .from(alertLabels)
                      .where(inArray(alertLabels.alertRuleId, ruleIds))
                : [];

        // Index by alertRuleId for O(1) lookup when building the response
        const sitesByRule = new Map<number, number[]>();
        for (const row of siteRows) {
            const existing = sitesByRule.get(row.alertRuleId) ?? [];
            existing.push(row.siteId);
            sitesByRule.set(row.alertRuleId, existing);
        }

        const healthChecksByRule = new Map<number, number[]>();
        for (const row of healthCheckRows) {
            const existing = healthChecksByRule.get(row.alertRuleId) ?? [];
            existing.push(row.healthCheckId);
            healthChecksByRule.set(row.alertRuleId, existing);
        }

        const resourcesByRule = new Map<number, number[]>();
        for (const row of resourceRows) {
            const existing = resourcesByRule.get(row.alertRuleId) ?? [];
            existing.push(row.resourceId);
            resourcesByRule.set(row.alertRuleId, existing);
        }

        const labelsByRule = new Map<number, number[]>();
        for (const row of labelRows) {
            const existing = labelsByRule.get(row.alertRuleId) ?? [];
            existing.push(row.labelId);
            labelsByRule.set(row.alertRuleId, existing);
        }

        return response<ListAlertRulesResponse>(res, {
            data: {
                alertRules: list.map((rule) => ({
                    alertRuleId: rule.alertRuleId,
                    orgId: rule.orgId,
                    name: rule.name,
                    eventType: rule.eventType,
                    enabled: rule.enabled,
                    cooldownSeconds: rule.cooldownSeconds,
                    lastTriggeredAt: rule.lastTriggeredAt ?? null,
                    createdAt: rule.createdAt,
                    updatedAt: rule.updatedAt,
                    allSites: rule.allSites,
                    allHealthChecks: rule.allHealthChecks,
                    allResources: rule.allResources,
                    siteIds: sitesByRule.get(rule.alertRuleId) ?? [],
                    healthCheckIds:
                        healthChecksByRule.get(rule.alertRuleId) ?? [],
                    resourceIds: resourcesByRule.get(rule.alertRuleId) ?? [],
                    labelIds: labelsByRule.get(rule.alertRuleId) ?? []
                })),
                pagination: {
                    total: count,
                    limit,
                    offset
                }
            },
            success: true,
            error: false,
            message: "Alert rules retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    aiAppLists,
    aiBudgets,
    aiGuardrails,
    aiModels,
    aiProviders,
    db,
    resources,
    roleAiAppLists,
    roleAiGovernance,
    roles,
    siteResources,
    virtualApiKeys
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { and, eq, inArray } from "drizzle-orm";
import {
    parsePiiDetectors,
    parseRegexRules
} from "@server/lib/aiGovernance/guardrails";
import { roleAppsFromLists } from "@server/lib/aiGovernance/roleApps";
import type {
    AiGovernanceOverviewRow,
    AiGovernanceScopeType,
    GetAiGovernanceOverviewResponse
} from "@server/routers/aiGovernance/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

// Rows are grouped by scope type in this order.
const SCOPE_ORDER: AiGovernanceScopeType[] = [
    "org",
    "role",
    "provider",
    "model",
    "resource",
    "siteResource",
    "virtualApiKey"
];

type ScopeColumns = {
    providerId: number | null;
    modelId: number | null;
    resourceId: number | null;
    siteResourceId: number | null;
    roleId: number | null;
    virtualApiKeyId: string | null;
};

function scopeOf(row: ScopeColumns): {
    type: AiGovernanceScopeType;
    id: number | string | null;
} {
    if (row.providerId !== null)
        return { type: "provider", id: row.providerId };
    if (row.modelId !== null) return { type: "model", id: row.modelId };
    if (row.resourceId !== null)
        return { type: "resource", id: row.resourceId };
    if (row.siteResourceId !== null) {
        return { type: "siteResource", id: row.siteResourceId };
    }
    if (row.roleId !== null) return { type: "role", id: row.roleId };
    if (row.virtualApiKeyId !== null) {
        return { type: "virtualApiKey", id: row.virtualApiKeyId };
    }
    return { type: "org", id: null };
}

const keyOf = (type: AiGovernanceScopeType, id: number | string | null) =>
    `${type}:${id ?? ""}`;

/** Names (and niceIds) of the scopes the overview shows. */
async function getScopeNames(
    orgId: string,
    ids: Map<AiGovernanceScopeType, Set<number | string>>
): Promise<
    Map<
        string,
        { name: string; niceId: string | null; providerName: string | null }
    >
> {
    const result = new Map<
        string,
        { name: string; niceId: string | null; providerName: string | null }
    >();
    const numeric = (type: AiGovernanceScopeType) =>
        [...(ids.get(type) ?? [])].filter(
            (id): id is number => typeof id === "number"
        );
    const text = (type: AiGovernanceScopeType) =>
        [...(ids.get(type) ?? [])].filter(
            (id): id is string => typeof id === "string"
        );

    const roleIds = numeric("role");
    const providerIds = numeric("provider");
    const modelIds = numeric("model");
    const resourceIds = numeric("resource");
    const siteResourceIds = numeric("siteResource");
    const keyIds = text("virtualApiKey");

    const [roleRows, providerRows, modelRows, resourceRows, siteRows, keyRows] =
        await Promise.all([
            roleIds.length
                ? db
                      .select({ id: roles.roleId, name: roles.name })
                      .from(roles)
                      .where(
                          and(
                              eq(roles.orgId, orgId),
                              inArray(roles.roleId, roleIds)
                          )
                      )
                : [],
            providerIds.length
                ? db
                      .select({
                          id: aiProviders.providerId,
                          name: aiProviders.name,
                          niceId: aiProviders.niceId
                      })
                      .from(aiProviders)
                      .where(
                          and(
                              eq(aiProviders.orgId, orgId),
                              inArray(aiProviders.providerId, providerIds)
                          )
                      )
                : [],
            modelIds.length
                ? db
                      .select({
                          id: aiModels.modelId,
                          name: aiModels.name,
                          niceId: aiProviders.niceId,
                          providerName: aiProviders.name
                      })
                      .from(aiModels)
                      .innerJoin(
                          aiProviders,
                          eq(aiProviders.providerId, aiModels.providerId)
                      )
                      .where(
                          and(
                              eq(aiProviders.orgId, orgId),
                              inArray(aiModels.modelId, modelIds)
                          )
                      )
                : [],
            resourceIds.length
                ? db
                      .select({
                          id: resources.resourceId,
                          name: resources.name,
                          niceId: resources.niceId
                      })
                      .from(resources)
                      .where(
                          and(
                              eq(resources.orgId, orgId),
                              inArray(resources.resourceId, resourceIds)
                          )
                      )
                : [],
            siteResourceIds.length
                ? db
                      .select({
                          id: siteResources.siteResourceId,
                          name: siteResources.name,
                          niceId: siteResources.niceId
                      })
                      .from(siteResources)
                      .where(
                          and(
                              eq(siteResources.orgId, orgId),
                              inArray(
                                  siteResources.siteResourceId,
                                  siteResourceIds
                              )
                          )
                      )
                : [],
            keyIds.length
                ? db
                      .select({
                          id: virtualApiKeys.virtualApiKeyId,
                          name: virtualApiKeys.name
                      })
                      .from(virtualApiKeys)
                      .where(
                          and(
                              eq(virtualApiKeys.orgId, orgId),
                              inArray(virtualApiKeys.virtualApiKeyId, keyIds)
                          )
                      )
                : []
        ]);

    for (const r of roleRows) {
        result.set(keyOf("role", r.id), {
            name: r.name,
            niceId: null,
            providerName: null
        });
    }
    for (const r of providerRows) {
        result.set(keyOf("provider", r.id), {
            name: r.name,
            niceId: r.niceId,
            providerName: null
        });
    }
    for (const r of modelRows) {
        result.set(keyOf("model", r.id), {
            name: r.name,
            niceId: r.niceId,
            providerName: r.providerName
        });
    }
    for (const r of resourceRows) {
        result.set(keyOf("resource", r.id), {
            name: r.name,
            niceId: r.niceId,
            providerName: null
        });
    }
    for (const r of siteRows) {
        result.set(keyOf("siteResource", r.id), {
            name: r.name,
            niceId: r.niceId,
            providerName: null
        });
    }
    for (const r of keyRows) {
        result.set(keyOf("virtualApiKey", r.id), {
            name: r.name ?? r.id,
            niceId: null,
            providerName: null
        });
    }
    return result;
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/ai-governance/overview",
    description:
        "List every scope of an organization with AI governance configured (budgets, guardrails, and for roles the AI apps they block, guard or route), one row per scope. Read only: each scope is configured on its own endpoints.",
    tags: [OpenAPITags.Org],
    request: { params: paramsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getAiGovernanceOverview(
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

        const [budgetRows, guardrailRows, governanceRows, roleListRows] =
            await Promise.all([
                db.select().from(aiBudgets).where(eq(aiBudgets.orgId, orgId)),
                db
                    .select()
                    .from(aiGuardrails)
                    .where(eq(aiGuardrails.orgId, orgId)),
                db
                    .select()
                    .from(roleAiGovernance)
                    .where(eq(roleAiGovernance.orgId, orgId)),
                db
                    .select({
                        roleId: roleAiAppLists.roleId,
                        aiAppListId: aiAppLists.aiAppListId,
                        mode: aiAppLists.mode,
                        apps: aiAppLists.apps,
                        routing: aiAppLists.routing,
                        gatewaySiteResourceId: aiAppLists.gatewaySiteResourceId
                    })
                    .from(roleAiAppLists)
                    .innerJoin(
                        aiAppLists,
                        eq(aiAppLists.aiAppListId, roleAiAppLists.aiAppListId)
                    )
                    .where(eq(aiAppLists.orgId, orgId))
            ]);

        const rows = new Map<string, AiGovernanceOverviewRow>();
        const ids = new Map<AiGovernanceScopeType, Set<number | string>>();
        const rowFor = (
            type: AiGovernanceScopeType,
            id: number | string | null
        ) => {
            const key = keyOf(type, id);
            let row = rows.get(key);
            if (!row) {
                row = {
                    scopeType: type,
                    scopeId: id,
                    name: "",
                    niceId: null,
                    providerName: null,
                    budgets: [],
                    guardrails: null,
                    apps: null
                };
                rows.set(key, row);
                if (id !== null) {
                    const set = ids.get(type) ?? new Set();
                    set.add(id);
                    ids.set(type, set);
                }
            }
            return row;
        };

        for (const budget of budgetRows) {
            const scope = scopeOf(budget);
            rowFor(scope.type, scope.id).budgets.push({
                budgetId: budget.budgetId,
                amount: budget.amount,
                unit: budget.unit,
                period: budget.period,
                enforcement: budget.enforcement,
                enabled: budget.enabled
            });
        }

        for (const guardrail of guardrailRows) {
            const scope = scopeOf(guardrail);
            rowFor(scope.type, scope.id).guardrails = {
                guardrailId: guardrail.guardrailId,
                enabled: guardrail.enabled,
                secretsEnabled: guardrail.secretsEnabled,
                piiDetectorCount: parsePiiDetectors(guardrail.piiDetectors)
                    .length,
                regexRuleCount: parseRegexRules(guardrail.regexRules).length
            };
        }

        const listsByRole = new Map<number, typeof roleListRows>();
        for (const list of roleListRows) {
            const lists = listsByRole.get(list.roleId) ?? [];
            lists.push(list);
            listsByRole.set(list.roleId, lists);
        }
        const governanceByRole = new Map(
            governanceRows.map((g) => [g.roleId, g])
        );
        const governedRoleIds = new Set([
            ...listsByRole.keys(),
            ...governanceRows
                .filter((g) => g.enabled || g.requireApproval)
                .map((g) => g.roleId)
        ]);
        for (const roleId of governedRoleIds) {
            const { apps } = roleAppsFromLists(
                (listsByRole.get(roleId) ?? []).map((l) => ({
                    ...l,
                    roleCount: 1
                }))
            );
            const states = Object.values(apps);
            const governance = governanceByRole.get(roleId);
            if (
                states.length === 0 &&
                !governance?.enabled &&
                !governance?.requireApproval
            ) {
                continue;
            }
            rowFor("role", roleId).apps = {
                enabled: governance?.enabled ?? false,
                requireApproval: governance?.requireApproval ?? false,
                blocked: states.filter((s) => s === "block").length,
                guarded: states.filter((s) => s === "guard").length,
                routed: states.filter((s) => s === "gateway").length
            };
        }

        const names = await getScopeNames(orgId, ids);
        const result: AiGovernanceOverviewRow[] = [];
        for (const row of rows.values()) {
            if (row.scopeType === "org") {
                result.push(row);
                continue;
            }
            const named = names.get(keyOf(row.scopeType, row.scopeId));
            // Scopes from another org can't be configured here; skip them.
            if (!named) continue;
            result.push({ ...row, ...named });
        }
        result.sort(
            (a, b) =>
                SCOPE_ORDER.indexOf(a.scopeType) -
                    SCOPE_ORDER.indexOf(b.scopeType) ||
                a.name.localeCompare(b.name)
        );

        return response<GetAiGovernanceOverviewResponse>(res, {
            data: { rows: result },
            success: true,
            error: false,
            message: "AI governance overview retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

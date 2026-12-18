import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    db,
    aiAppLists,
    roleAiAppLists,
    roleAiGovernance,
    siteResources,
    type AiAppList
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { pushPoliciesForRoles } from "@server/lib/olmPolicies";
import {
    AI_GUARDRAIL_ACTIONS,
    aiAppSupportsRegulation
} from "@app/lib/aiAppCatalog";
import { checkRegulateListSettings } from "#dynamic/lib/aiGovernance/regulation";
import {
    aiAppIdsSchema,
    aiPiiDetectorsSchema,
    aiRegexRuleSchema,
    getRoleIdsUsingAiAppList,
    MAX_AI_REGEX_RULES,
    parseListApps,
    parseListPii,
    parseListRules
} from "@server/lib/aiGovernance/lists";
import {
    AI_APP_LIST_MODES,
    AI_APP_LIST_ROUTINGS,
    type AiAppListDetail,
    type AiAppListSummary,
    type CreateAiAppListResponse,
    type GetAiAppListResponse,
    type ListAiAppListsResponse,
    type UpdateAiAppListResponse
} from "@server/routers/aiGovernance/types";

const orgParamsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const listParamsSchema = z.strictObject({
    orgId: z.string().nonempty(),
    listId: z.coerce.number<string>().int().positive()
});

// Settings shared by create and update. Guardrails and routing only apply to
// regulate lists and are ignored on block lists.
const settingsSchema = {
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(1000).nullable().optional(),
    apps: aiAppIdsSchema,
    secretsEnabled: z.boolean().optional(),
    secretsAction: z.enum(AI_GUARDRAIL_ACTIONS).optional(),
    piiDetectors: aiPiiDetectorsSchema.optional(),
    regexRules: z.array(aiRegexRuleSchema).max(MAX_AI_REGEX_RULES).optional(),
    routing: z.enum(AI_APP_LIST_ROUTINGS).optional(),
    gatewaySiteResourceId: z.number().int().positive().nullable().optional()
};

const createBodySchema = z.strictObject({
    // Fixed once the list exists
    mode: z.enum(AI_APP_LIST_MODES),
    ...settingsSchema
});

const updateBodySchema = z.strictObject(settingsSchema);

type Settings = z.infer<typeof updateBodySchema>;

function badRequest(error: z.ZodError) {
    return createHttpError(HttpCode.BAD_REQUEST, fromError(error).toString());
}

/**
 * The stored values for a list's settings, or an error message. Block lists
 * are free; a regulate list needs the org to be able to regulate apps (see
 * #dynamic/lib/aiGovernance/regulation, which also checks the gateway).
 */
async function toColumns(
    orgId: string,
    mode: "block" | "regulate",
    settings: Settings
): Promise<
    | Omit<AiAppList, "aiAppListId" | "orgId" | "mode" | "updatedAt">
    | { error: string }
> {
    const regulate = mode === "regulate";
    const routing = regulate ? (settings.routing ?? "device") : "device";
    const gatewaySiteResourceId =
        routing === "gateway" ? (settings.gatewaySiteResourceId ?? null) : null;
    const secretsEnabled = regulate
        ? (settings.secretsEnabled ?? false)
        : false;

    if (regulate) {
        const blockOnly = settings.apps.filter(
            (id) => !aiAppSupportsRegulation(id)
        );
        if (blockOnly.length > 0) {
            return {
                error: `These apps can only be blocked: ${blockOnly.join(", ")}`
            };
        }
        // A regulate list with nothing set up uses no paid feature, so an
        // unlicensed org can create one and see what it can configure.
        const unconfigured =
            settings.apps.length === 0 &&
            !secretsEnabled &&
            routing === "device" &&
            (settings.piiDetectors ?? []).length === 0 &&
            (settings.regexRules ?? []).length === 0;
        if (!unconfigured) {
            const error = await checkRegulateListSettings(orgId, {
                secretsEnabled,
                routing,
                gatewaySiteResourceId
            });
            if (error) return { error };
        }
    }

    return {
        name: settings.name,
        description: settings.description ?? null,
        apps: JSON.stringify(settings.apps),
        secretsEnabled,
        secretsAction: settings.secretsAction ?? "block",
        piiDetectors: JSON.stringify(
            regulate ? (settings.piiDetectors ?? []) : []
        ),
        regexRules: JSON.stringify(regulate ? (settings.regexRules ?? []) : []),
        routing,
        gatewaySiteResourceId
    };
}

async function getGatewayNames(
    ids: (number | null)[]
): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => id != null))];
    if (unique.length === 0) return new Map();
    const rows = await db
        .select({
            siteResourceId: siteResources.siteResourceId,
            name: siteResources.name
        })
        .from(siteResources)
        .where(inArray(siteResources.siteResourceId, unique));
    return new Map(rows.map((r) => [r.siteResourceId, r.name]));
}

async function getRoleCounts(ids: number[]): Promise<Map<number, number>> {
    if (ids.length === 0) return new Map();
    const rows = await db
        .select({ id: roleAiAppLists.aiAppListId, roles: count() })
        .from(roleAiAppLists)
        .where(inArray(roleAiAppLists.aiAppListId, ids))
        .groupBy(roleAiAppLists.aiAppListId);
    return new Map(rows.map((r) => [r.id, Number(r.roles)]));
}

function toSummary(
    list: AiAppList,
    gatewayNames: Map<number, string>,
    roleCounts: Map<number, number>
): AiAppListSummary {
    return {
        aiAppListId: list.aiAppListId,
        name: list.name,
        description: list.description,
        mode: list.mode === "regulate" ? "regulate" : "block",
        apps: parseListApps(list.apps),
        secretsEnabled: list.secretsEnabled,
        piiDetectorCount: parseListPii(list.piiDetectors).length,
        regexRuleCount: parseListRules(list.regexRules).length,
        routing: list.routing === "gateway" ? "gateway" : "device",
        gatewaySiteResourceId: list.gatewaySiteResourceId,
        gatewayName:
            list.gatewaySiteResourceId != null
                ? (gatewayNames.get(list.gatewaySiteResourceId) ?? null)
                : null,
        roleCount: roleCounts.get(list.aiAppListId) ?? 0,
        updatedAt: list.updatedAt
    };
}

async function toDetail(list: AiAppList): Promise<AiAppListDetail> {
    const [gatewayNames, roleCounts] = await Promise.all([
        getGatewayNames([list.gatewaySiteResourceId]),
        getRoleCounts([list.aiAppListId])
    ]);
    const {
        piiDetectorCount: _pii,
        regexRuleCount: _count,
        ...summary
    } = toSummary(list, gatewayNames, roleCounts);
    return {
        ...summary,
        secretsAction: list.secretsAction,
        piiDetectors: parseListPii(list.piiDetectors),
        regexRules: parseListRules(list.regexRules)
    };
}

async function findList(
    orgId: string,
    listId: number
): Promise<AiAppList | undefined> {
    const [list] = await db
        .select()
        .from(aiAppLists)
        .where(
            and(eq(aiAppLists.aiAppListId, listId), eq(aiAppLists.orgId, orgId))
        )
        .limit(1);
    return list;
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/ai-app-lists",
    description:
        "List the AI Governances (block and regulate) of an organization.",
    tags: [OpenAPITags.Org],
    request: { params: orgParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function listAiAppLists(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId } = parsedParams.data;

        const rows = await db
            .select()
            .from(aiAppLists)
            .where(eq(aiAppLists.orgId, orgId))
            .orderBy(asc(aiAppLists.name));

        const [gatewayNames, roleCounts, approvalRoles] = await Promise.all([
            getGatewayNames(rows.map((r) => r.gatewaySiteResourceId)),
            getRoleCounts(rows.map((r) => r.aiAppListId)),
            db
                .select({ roleId: roleAiGovernance.roleId })
                .from(roleAiGovernance)
                .where(
                    and(
                        eq(roleAiGovernance.orgId, orgId),
                        eq(roleAiGovernance.enabled, true),
                        eq(roleAiGovernance.requireApproval, true)
                    )
                )
                .limit(1)
        ]);

        return response<ListAiAppListsResponse>(res, {
            data: {
                lists: rows.map((r) => toSummary(r, gatewayNames, roleCounts)),
                approvalsRequired: approvalRoles.length > 0
            },
            success: true,
            error: false,
            message: "AI Governances retrieved successfully",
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
    path: "/org/{orgId}/ai-app-list/{listId}",
    description: "Get an AI Governance, including its guardrail rules.",
    tags: [OpenAPITags.Org],
    request: { params: listParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getAiAppList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId, listId } = parsedParams.data;

        const list = await findList(orgId, listId);
        if (!list) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "AI Governance not found")
            );
        }

        return response<GetAiAppListResponse>(res, {
            data: await toDetail(list),
            success: true,
            error: false,
            message: "AI Governance retrieved successfully",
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
    method: "put",
    path: "/org/{orgId}/ai-app-list",
    description:
        "Create an AI Governance. mode (block or regulate) can't be changed later. Guardrails and routing only apply to regulate lists. Regulate lists need a license or subscription, and some apps can only be blocked.",
    tags: [OpenAPITags.Org],
    request: {
        params: orgParamsSchema,
        body: {
            content: { "application/json": { schema: createBodySchema } }
        }
    },
    responses: { 201: { description: "Successful response" } }
});

export async function createAiAppList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = createBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { orgId } = parsedParams.data;
        const { mode, ...settings } = parsedBody.data;

        const columns = await toColumns(orgId, mode, settings);
        if ("error" in columns) {
            return next(createHttpError(HttpCode.BAD_REQUEST, columns.error));
        }

        const [list] = await db
            .insert(aiAppLists)
            .values({
                orgId,
                mode,
                ...columns,
                updatedAt: Math.floor(Date.now() / 1000)
            })
            .returning();

        // No role can reference a new list yet, so there is nothing to push.

        return response<CreateAiAppListResponse>(res, {
            data: await toDetail(list),
            success: true,
            error: false,
            message: "AI Governance created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/ai-app-list/{listId}",
    description:
        "Update an AI Governance. Its mode can't be changed. Guardrails and routing are ignored on block lists.",
    tags: [OpenAPITags.Org],
    request: {
        params: listParamsSchema,
        body: {
            content: { "application/json": { schema: updateBodySchema } }
        }
    },
    responses: { 200: { description: "Successful response" } }
});

export async function updateAiAppList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = updateBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { orgId, listId } = parsedParams.data;

        const existing = await findList(orgId, listId);
        if (!existing) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "AI Governance not found")
            );
        }

        const columns = await toColumns(orgId, existing.mode, parsedBody.data);
        if ("error" in columns) {
            return next(createHttpError(HttpCode.BAD_REQUEST, columns.error));
        }

        const [list] = await db
            .update(aiAppLists)
            .set({ ...columns, updatedAt: Math.floor(Date.now() / 1000) })
            .where(
                and(
                    eq(aiAppLists.aiAppListId, listId),
                    eq(aiAppLists.orgId, orgId)
                )
            )
            .returning();
        if (!list) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "AI Governance not found")
            );
        }

        // Devices only get a new policy when what they enforce changed; the
        // version check in the pusher skips the rest.
        await pushPoliciesForRoles(
            orgId,
            await getRoleIdsUsingAiAppList(listId)
        );

        return response<UpdateAiAppListResponse>(res, {
            data: await toDetail(list),
            success: true,
            error: false,
            message: "AI Governance updated successfully",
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
    method: "delete",
    path: "/org/{orgId}/ai-app-list/{listId}",
    description: "Delete an AI Governance.",
    tags: [OpenAPITags.Org],
    request: { params: listParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function deleteAiAppList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId, listId } = parsedParams.data;

        // The join rows cascade, so find the roles first.
        const roleIds = await getRoleIdsUsingAiAppList(listId);

        const deleted = await db
            .delete(aiAppLists)
            .where(
                and(
                    eq(aiAppLists.aiAppListId, listId),
                    eq(aiAppLists.orgId, orgId)
                )
            )
            .returning({ aiAppListId: aiAppLists.aiAppListId });

        if (deleted.length === 0) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "AI Governance not found")
            );
        }

        await pushPoliciesForRoles(orgId, roleIds);

        return response<null>(res, {
            data: null,
            success: true,
            error: false,
            message: "AI Governance deleted successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    aiAppLists,
    db,
    roleAiAppLists,
    roleAiGovernance,
    roles,
    roleSiteResources,
    Transaction
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { and, count, eq, inArray } from "drizzle-orm";
import { pushPoliciesForRoles } from "@server/lib/olmPolicies";
import {
    aiAppSupportsRegulation,
    aiAppSupportsUpstream,
    getAiApp,
    isAiAppId
} from "@app/lib/aiAppCatalog";
import { checkRegulateListSettings } from "#dynamic/lib/aiGovernance/regulation";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import {
    enforcePaidFields,
    paidFeatureError,
    paidField
} from "@server/lib/billing/paidFields";
import { TierFeature, tierMatrix } from "@server/lib/billing/tierMatrix";
import { AI_APP_IDS_NOTE } from "@server/lib/aiGovernance/lists";
import {
    listSettingsFor,
    planRoleLists,
    ROLE_AI_APP_STATES,
    roleAppsFromLists,
    type RoleAiAppState,
    type RoleList
} from "@server/lib/aiGovernance/roleApps";
import type {
    GetRoleAiGovernanceResponse,
    RoleAiGovernanceValues,
    UpdateRoleAiGovernanceResponse
} from "@server/routers/aiGovernance/types";

const roleParamsSchema = z.strictObject({
    roleId: z.coerce.number<string>().int().positive()
});

const aiGovernancePaid = {
    feature: TierFeature.AiGovernance,
    label: "AI governance"
} as const;

// Every field is optional so a page can save only what it shows (the
// approvals tab only sends requireApproval).
const bodySchema = z.strictObject({
    enabled: z
        .boolean()
        .optional()
        .describe(
            "Whether the role governs AI apps at all. The other settings do nothing while this is off."
        ),
    requireApproval: paidField(
        z
            .boolean()
            .optional()
            .describe(
                "Hold guarded and routed apps until an admin approves each member's use of them."
            ),
        { ...aiGovernancePaid, off: [false] }
    ),
    // Not a paidField: only some of its values are paid. The handler checks.
    apps: z
        .record(
            z.string().refine(isAiAppId, { message: "Unknown AI app" }),
            z.enum(ROLE_AI_APP_STATES)
        )
        .optional()
        .describe(
            `AI app id to what the role does with it: block it, guard it on the device with the role's guardrails, or guard it and route its API requests through the AI gateway (gateway). Apps left out are not governed. Replaces the role's apps. Blocking is free; guard and gateway are a paid feature (AI governance) and are refused with 403 without it. ${AI_APP_IDS_NOTE}`
        ),
    gatewaySiteResourceId: paidField(
        z
            .number()
            .int()
            .positive()
            .nullable()
            .optional()
            .describe(
                "The AI gateway private resource (mode inference) that apps set to gateway go through; required when there are any. The role must have access to it."
            ),
        { ...aiGovernancePaid, off: [null] }
    )
});

function badRequest(error: z.ZodError) {
    return createHttpError(HttpCode.BAD_REQUEST, fromError(error).toString());
}

/** The lists a role selects, with how many roles select each. */
async function getRoleLists(
    roleId: number,
    trx: Transaction | typeof db = db
): Promise<RoleList[]> {
    const lists = await trx
        .select({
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
        .where(eq(roleAiAppLists.roleId, roleId));
    if (lists.length === 0) return [];

    const counts = await trx
        .select({ id: roleAiAppLists.aiAppListId, roles: count() })
        .from(roleAiAppLists)
        .where(
            inArray(
                roleAiAppLists.aiAppListId,
                lists.map((l) => l.aiAppListId)
            )
        )
        .groupBy(roleAiAppLists.aiAppListId);
    const countById = new Map(counts.map((c) => [c.id, Number(c.roles)]));

    return lists.map((l) => ({
        ...l,
        roleCount: countById.get(l.aiAppListId) ?? 1
    }));
}

async function getValues(roleId: number): Promise<RoleAiGovernanceValues> {
    const [row] = await db
        .select()
        .from(roleAiGovernance)
        .where(eq(roleAiGovernance.roleId, roleId))
        .limit(1);
    const { apps, gatewaySiteResourceId } = roleAppsFromLists(
        await getRoleLists(roleId)
    );
    return {
        enabled: row?.enabled ?? false,
        requireApproval: row?.requireApproval ?? false,
        apps,
        gatewaySiteResourceId
    };
}

function regulatesMore(
    next: Record<string, RoleAiAppState>,
    current: Record<string, RoleAiAppState>
): boolean {
    return Object.entries(next).some(
        ([id, state]) => state !== "block" && current[id] !== state
    );
}

function routesWithoutGateway(
    apps: Record<string, RoleAiAppState>,
    gatewaySiteResourceId: number | null
): boolean {
    return (
        gatewaySiteResourceId === null &&
        Object.values(apps).includes("gateway")
    );
}

/** Why these app states can't be saved, or null. */
async function checkApps(
    orgId: string,
    roleId: number,
    apps: Record<string, RoleAiAppState>,
    gatewaySiteResourceId: number | null
): Promise<string | null> {
    const states = Object.entries(apps);
    const regulated = states.filter(([, s]) => s !== "block");
    if (regulated.length === 0) return null;

    const blockOnly = regulated
        .filter(([id]) => !aiAppSupportsRegulation(id))
        .map(([id]) => getAiApp(id)?.name ?? id);
    if (blockOnly.length > 0) {
        return `These apps can only be blocked: ${blockOnly.join(", ")}`;
    }
    const noGateway = regulated
        .filter(([id, s]) => s === "gateway" && !aiAppSupportsUpstream(id))
        .map(([id]) => getAiApp(id)?.name ?? id);
    if (noGateway.length > 0) {
        return `These apps can't be routed through a gateway: ${noGateway.join(", ")}`;
    }

    const routed = regulated.some(([, s]) => s === "gateway");
    const error = await checkRegulateListSettings(orgId, {
        routing: routed ? "gateway" : "device",
        gatewaySiteResourceId: routed ? gatewaySiteResourceId : null
    });
    if (error || !routed || gatewaySiteResourceId == null) return error;

    // Members reach the gateway through the role, so it needs access.
    const [access] = await db
        .select({ roleId: roleSiteResources.roleId })
        .from(roleSiteResources)
        .where(
            and(
                eq(roleSiteResources.roleId, roleId),
                eq(roleSiteResources.siteResourceId, gatewaySiteResourceId)
            )
        )
        .limit(1);
    if (!access) {
        return "The role must have access to the AI gateway resource";
    }
    return null;
}

const LIST_NAMES: Record<RoleAiAppState, string> = {
    block: "blocked apps",
    guard: "guarded apps",
    gateway: "apps routed through the gateway"
};

/** Makes the role's lists hold these apps. */
async function setRoleApps(
    trx: Transaction,
    role: { roleId: number; orgId: string; name: string },
    apps: Record<string, RoleAiAppState>,
    gatewaySiteResourceId: number | null
): Promise<void> {
    const current = await getRoleLists(role.roleId, trx);
    const plan = planRoleLists(current, { apps, gatewaySiteResourceId });
    const updatedAt = Math.floor(Date.now() / 1000);

    if (plan.unlink.length > 0) {
        await trx
            .delete(roleAiAppLists)
            .where(
                and(
                    eq(roleAiAppLists.roleId, role.roleId),
                    inArray(roleAiAppLists.aiAppListId, plan.unlink)
                )
            );
    }
    if (plan.remove.length > 0) {
        // The role's join rows cascade.
        await trx
            .delete(aiAppLists)
            .where(inArray(aiAppLists.aiAppListId, plan.remove));
    }
    for (const update of plan.update) {
        await trx
            .update(aiAppLists)
            .set({
                apps: JSON.stringify(update.apps),
                gatewaySiteResourceId: update.gatewaySiteResourceId,
                updatedAt
            })
            .where(eq(aiAppLists.aiAppListId, update.aiAppListId));
    }
    for (const create of plan.create) {
        const [list] = await trx
            .insert(aiAppLists)
            .values({
                orgId: role.orgId,
                name: `${role.name}: ${LIST_NAMES[create.kind]}`,
                description: null,
                ...listSettingsFor(create.kind),
                apps: JSON.stringify(create.apps),
                gatewaySiteResourceId: create.gatewaySiteResourceId,
                updatedAt
            })
            .returning({ aiAppListId: aiAppLists.aiAppListId });
        await trx
            .insert(roleAiAppLists)
            .values({ roleId: role.roleId, aiAppListId: list.aiAppListId });
    }
}

registry.registerPath({
    method: "get",
    path: "/role/{roleId}/ai-governance",
    description:
        "Get the AI app governance applied to a role's members: whether it is on, whether regulated apps need approval, what the role does with each AI app, and the gateway routed apps go through.",
    tags: [OpenAPITags.Role],
    request: { params: roleParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getRoleAiGovernance(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = roleParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { roleId } = parsedParams.data;

        return response<GetRoleAiGovernanceResponse>(res, {
            data: await getValues(roleId),
            success: true,
            error: false,
            message: "Role AI governance retrieved successfully",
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
    method: "post",
    path: "/role/{roleId}/ai-governance",
    description:
        "Update the AI app governance applied to a role's members. Fields left out keep their value. The role's guardrails are set with the AI guardrail endpoints (roleId scope).",
    tags: [OpenAPITags.Role],
    request: {
        params: roleParamsSchema,
        body: { content: { "application/json": { schema: bodySchema } } }
    },
    responses: { 200: { description: "Successful response" } }
});

export async function updateRoleAiGovernance(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = roleParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { roleId } = parsedParams.data;
        const body = parsedBody.data;

        const [role] = await db
            .select({
                roleId: roles.roleId,
                orgId: roles.orgId,
                name: roles.name
            })
            .from(roles)
            .where(eq(roles.roleId, roleId))
            .limit(1);
        if (!role || !role.orgId) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Role with ID ${roleId} not found`
                )
            );
        }
        const orgId = role.orgId;

        const current = await getValues(roleId);
        const paidError = await enforcePaidFields(orgId, body, bodySchema, {
            requireApproval: current.requireApproval,
            gatewaySiteResourceId: current.gatewaySiteResourceId
        });
        if (paidError) return next(paidError);

        const enabled = body.enabled ?? current.enabled;
        const requireApproval = body.requireApproval ?? current.requireApproval;

        if (
            body.apps !== undefined ||
            body.gatewaySiteResourceId !== undefined
        ) {
            const apps = body.apps ?? current.apps;
            const gatewaySiteResourceId =
                body.gatewaySiteResourceId !== undefined
                    ? body.gatewaySiteResourceId
                    : current.gatewaySiteResourceId;
            const licensed = await isLicensedOrSubscribed(
                orgId,
                tierMatrix[TierFeature.AiGovernance]
            );
            if (!licensed && regulatesMore(apps, current.apps)) {
                return next(paidFeatureError("Guarding or routing AI apps"));
            }
            const error = licensed
                ? await checkApps(orgId, roleId, apps, gatewaySiteResourceId)
                : routesWithoutGateway(apps, gatewaySiteResourceId)
                  ? "Select an AI gateway resource to route through"
                  : null;
            if (error) {
                return next(createHttpError(HttpCode.BAD_REQUEST, error));
            }

            await db.transaction(async (trx) => {
                await trx
                    .insert(roleAiGovernance)
                    .values({ roleId, orgId, enabled, requireApproval })
                    .onConflictDoUpdate({
                        target: roleAiGovernance.roleId,
                        set: { enabled, requireApproval }
                    });
                await setRoleApps(
                    trx,
                    { roleId, orgId, name: role.name },
                    apps,
                    gatewaySiteResourceId
                );
            });
        } else {
            await db
                .insert(roleAiGovernance)
                .values({ roleId, orgId, enabled, requireApproval })
                .onConflictDoUpdate({
                    target: roleAiGovernance.roleId,
                    set: { enabled, requireApproval }
                });
        }

        await pushPoliciesForRoles(orgId, [roleId]);

        return response<UpdateRoleAiGovernanceResponse>(res, {
            data: await getValues(roleId),
            success: true,
            error: false,
            message: "Role AI governance updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

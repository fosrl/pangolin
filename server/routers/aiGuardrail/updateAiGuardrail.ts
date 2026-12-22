import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiGuardrails, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { eq } from "drizzle-orm";
import { toAiGuardrailView } from "@server/lib/aiGovernance/guardrails";
import { enforcePaidFields, paidField } from "@server/lib/billing/paidFields";
import {
    guardrailFields,
    guardrailPaid
} from "@server/routers/aiGuardrail/guardrailFields";
import { pushPoliciesForRoles } from "@server/lib/olmPolicies";
import type { CreateOrEditAiGuardrailResponse } from "@server/routers/aiGuardrail/types";
import {
    checkGuardrailScopeOwnership,
    GUARDRAIL_SCOPE_ERROR,
    guardrailScopeFieldCount,
    guardrailScopeTaken
} from "@server/routers/aiGuardrail/scope";

const paramsSchema = z.strictObject({
    guardrailId: z.coerce.number().int().positive()
});

const bodySchema = z.strictObject({
    providerId: z.coerce.number().int().positive().nullable().optional(),
    modelId: z.coerce.number().int().positive().nullable().optional(),
    resourceId: z.coerce.number().int().positive().nullable().optional(),
    siteResourceId: z.coerce.number().int().positive().nullable().optional(),
    roleId: z.coerce.number().int().positive().nullable().optional(),
    virtualApiKeyId: z.string().nonempty().nullable().optional(),
    secretsEnabled: paidField(
        guardrailFields.secretsEnabled.optional(),
        guardrailPaid.secretsEnabled
    ),
    secretsAction: paidField(
        guardrailFields.secretsAction.optional(),
        guardrailPaid.secretsAction
    ),
    piiDetectors: paidField(
        guardrailFields.piiDetectors.optional(),
        guardrailPaid.piiDetectors
    ),
    regexRules: paidField(
        guardrailFields.regexRules.optional(),
        guardrailPaid.regexRules
    ),
    enabled: paidField(
        guardrailFields.enabled.optional(),
        guardrailPaid.enabled
    )
});

registry.registerPath({
    method: "post",
    path: "/ai-guardrail/{guardrailId}",
    description:
        "Update AI guardrails. Fields left out keep their value; send null for a scope field to clear it.",
    tags: [OpenAPITags.AiGuardrail],
    request: {
        params: paramsSchema,
        body: { content: { "application/json": { schema: bodySchema } } }
    },
    responses: { 200: { description: "Successful response" } }
});

export async function updateAiGuardrail(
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
        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { guardrailId } = parsedParams.data;
        const body = parsedBody.data;

        const [existing] =
            req.aiGuardrail && req.aiGuardrail.guardrailId === guardrailId
                ? [req.aiGuardrail]
                : await db
                      .select()
                      .from(aiGuardrails)
                      .where(eq(aiGuardrails.guardrailId, guardrailId))
                      .limit(1);
        if (!existing) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `AI guardrail with ID ${guardrailId} not found`
                )
            );
        }
        const orgId = existing.orgId;

        // Validate against the merged next state, not just the body.
        const nextScope = {
            providerId:
                body.providerId !== undefined
                    ? body.providerId
                    : existing.providerId,
            modelId:
                body.modelId !== undefined ? body.modelId : existing.modelId,
            resourceId:
                body.resourceId !== undefined
                    ? body.resourceId
                    : existing.resourceId,
            siteResourceId:
                body.siteResourceId !== undefined
                    ? body.siteResourceId
                    : existing.siteResourceId,
            roleId: body.roleId !== undefined ? body.roleId : existing.roleId,
            virtualApiKeyId:
                body.virtualApiKeyId !== undefined
                    ? body.virtualApiKeyId
                    : existing.virtualApiKeyId
        };

        if (guardrailScopeFieldCount(nextScope) > 1) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, GUARDRAIL_SCOPE_ERROR)
            );
        }

        const ownershipError = await checkGuardrailScopeOwnership(orgId, {
            providerId: body.providerId,
            modelId: body.modelId,
            resourceId: body.resourceId,
            siteResourceId: body.siteResourceId,
            roleId: body.roleId,
            virtualApiKeyId: body.virtualApiKeyId
        });
        if (ownershipError) {
            return next(createHttpError(HttpCode.NOT_FOUND, ownershipError));
        }

        const paidError = await enforcePaidFields(
            orgId,
            body,
            bodySchema,
            existing
        );
        if (paidError) return next(paidError);

        if (await guardrailScopeTaken(orgId, nextScope, guardrailId)) {
            return next(
                createHttpError(
                    HttpCode.CONFLICT,
                    "Guardrails already exist for this scope"
                )
            );
        }

        const updateData: Partial<typeof aiGuardrails.$inferInsert> = {
            ...nextScope,
            updatedAt: Date.now()
        };
        if (body.secretsEnabled !== undefined) {
            updateData.secretsEnabled = body.secretsEnabled;
        }
        if (body.secretsAction !== undefined) {
            updateData.secretsAction = body.secretsAction;
        }
        if (body.piiDetectors !== undefined) {
            updateData.piiDetectors = JSON.stringify(body.piiDetectors);
        }
        if (body.regexRules !== undefined) {
            updateData.regexRules = JSON.stringify(body.regexRules);
        }
        if (body.enabled !== undefined) {
            updateData.enabled = body.enabled;
        }

        const [guardrail] = await db
            .update(aiGuardrails)
            .set(updateData)
            .where(eq(aiGuardrails.guardrailId, guardrailId))
            .returning();

        const roleIds = [existing.roleId, guardrail.roleId].filter(
            (id): id is number => id !== null
        );
        if (roleIds.length > 0) {
            await pushPoliciesForRoles(orgId, [...new Set(roleIds)]);
        }

        return response<CreateOrEditAiGuardrailResponse>(res, {
            data: { guardrail: toAiGuardrailView(guardrail) },
            success: true,
            error: false,
            message: "AI guardrail updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

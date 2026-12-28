import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiGuardrails, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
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
    guardrailScopeTaken,
    refineGuardrailScopeFields
} from "@server/routers/aiGuardrail/scope";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const bodySchema = z
    .strictObject({
        providerId: z.coerce.number().int().positive().optional(),
        modelId: z.coerce.number().int().positive().optional(),
        resourceId: z.coerce.number().int().positive().optional(),
        siteResourceId: z.coerce.number().int().positive().optional(),
        roleId: z.coerce.number().int().positive().optional(),
        virtualApiKeyId: z.string().nonempty().optional(),
        secretsEnabled: paidField(
            guardrailFields.secretsEnabled.optional().default(false),
            guardrailPaid.secretsEnabled
        ),
        secretsAction: paidField(
            guardrailFields.secretsAction.optional().default("block"),
            guardrailPaid.secretsAction
        ),
        piiDetectors: paidField(
            guardrailFields.piiDetectors.optional().default([]),
            guardrailPaid.piiDetectors
        ),
        regexRules: paidField(
            guardrailFields.regexRules.optional().default([]),
            guardrailPaid.regexRules
        ),
        // Not paid here: a new guardrail does nothing without the fields above
        enabled: guardrailFields.enabled.optional().default(true)
    })
    .superRefine((data, ctx) => refineGuardrailScopeFields(data, ctx));

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/ai-guardrail",
    description:
        "Create the AI guardrails (secrets detection, PII detectors, custom regex rules) for one scope: a provider, model, public resource, private resource, role or virtual API key, or the whole organization when none is set. A scope has at most one guardrail. Devices enforce the guardrails of their user's roles on the AI apps the role guards or routes; the AI gateway enforces every scope that applies to a request.",
    tags: [OpenAPITags.AiGuardrail],
    request: {
        params: paramsSchema,
        body: { content: { "application/json": { schema: bodySchema } } }
    },
    responses: { 201: { description: "Successful response" } }
});

export async function createAiGuardrail(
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

        const { orgId } = parsedParams.data;
        const body = parsedBody.data;
        const scope = {
            providerId: body.providerId ?? null,
            modelId: body.modelId ?? null,
            resourceId: body.resourceId ?? null,
            siteResourceId: body.siteResourceId ?? null,
            roleId: body.roleId ?? null,
            virtualApiKeyId: body.virtualApiKeyId ?? null
        };

        const ownershipError = await checkGuardrailScopeOwnership(orgId, scope);
        if (ownershipError) {
            return next(createHttpError(HttpCode.NOT_FOUND, ownershipError));
        }

        const paidError = await enforcePaidFields(orgId, body, bodySchema);
        if (paidError) return next(paidError);

        if (await guardrailScopeTaken(orgId, scope)) {
            return next(
                createHttpError(
                    HttpCode.CONFLICT,
                    "Guardrails already exist for this scope"
                )
            );
        }

        const now = Date.now();
        const [guardrail] = await db
            .insert(aiGuardrails)
            .values({
                orgId,
                ...scope,
                secretsEnabled: body.secretsEnabled,
                secretsAction: body.secretsAction,
                piiDetectors: JSON.stringify(body.piiDetectors),
                regexRules: JSON.stringify(body.regexRules),
                enabled: body.enabled,
                createdAt: now,
                updatedAt: now
            })
            .returning();

        if (guardrail.roleId !== null) {
            await pushPoliciesForRoles(orgId, [guardrail.roleId]);
        }

        return response<CreateOrEditAiGuardrailResponse>(res, {
            data: { guardrail: toAiGuardrailView(guardrail) },
            success: true,
            error: false,
            message: "AI guardrail created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { aiGuardrails, apiKeyOrg, db } from "@server/db";
import { and, eq } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { getFirstString, parseId } from "@server/lib/requestParams";
import { ownApiKeyOrg } from "@server/lib/requestAuthState";

export async function verifyApiKeyAiGuardrailAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    try {
        const apiKey = req.apiKey;
        const guardrailIdRaw = getFirstString(req.params.guardrailId);
        const guardrailId = parseId(guardrailIdRaw);

        if (!apiKey) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "Key not authenticated")
            );
        }

        if (Number.isNaN(guardrailId)) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "Invalid guardrail ID")
            );
        }

        const [guardrail] = await db
            .select()
            .from(aiGuardrails)
            .where(eq(aiGuardrails.guardrailId, guardrailId))
            .limit(1);

        if (!guardrail) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `AI guardrail with ID ${guardrailId} not found`
                )
            );
        }

        if (apiKey.isRoot) {
            req.aiGuardrail = guardrail;
            return next();
        }

        const orgId = guardrail.orgId;

        if (ownApiKeyOrg(req)?.orgId !== orgId) {
            const apiKeyOrgRes = await db
                .select()
                .from(apiKeyOrg)
                .where(
                    and(
                        eq(apiKeyOrg.apiKeyId, apiKey.apiKeyId),
                        eq(apiKeyOrg.orgId, orgId)
                    )
                )
                .limit(1);
            req.apiKeyOrg = apiKeyOrgRes[0];
        }

        if (!req.apiKeyOrg || ownApiKeyOrg(req)?.orgId !== orgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Key does not have access to this organization"
                )
            );
        }

        req.aiGuardrail = guardrail;
        return next();
    } catch (error) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Error verifying AI guardrail access"
            )
        );
    }
}

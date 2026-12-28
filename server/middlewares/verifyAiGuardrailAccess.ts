import { Request, Response, NextFunction } from "express";
import { aiGuardrails, db, userOrgs } from "@server/db";
import { and, eq } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import { getUserOrgRoleIds } from "@server/lib/userOrgRoles";
import { getFirstString, parseId } from "@server/lib/requestParams";
import { ownUserOrg } from "@server/lib/requestAuthState";

export async function verifyAiGuardrailAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    try {
        const userId = req.user!.userId;
        const guardrailIdRaw = getFirstString(req.params.guardrailId);
        const guardrailId = parseId(guardrailIdRaw);

        if (!userId) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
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

        const orgId = guardrail.orgId;

        if (ownUserOrg(req)?.orgId !== orgId) {
            const userOrgRole = await db
                .select()
                .from(userOrgs)
                .where(
                    and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId))
                )
                .limit(1);
            req.userOrg = userOrgRole[0];
        }

        if (!req.userOrg || ownUserOrg(req)?.orgId !== orgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        if (req.orgPolicyAllowed === undefined && req.userOrg.orgId) {
            const policyCheck = await checkOrgAccessPolicy({
                orgId: req.userOrg.orgId,
                userId,
                session: req.session
            });
            req.orgPolicyAllowed = policyCheck.allowed;
            if (!policyCheck.allowed || policyCheck.error) {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "" + (policyCheck.error || "Unknown error")
                    )
                );
            }
        }

        req.userOrgId = orgId;
        req.userOrgRoleIds = await getUserOrgRoleIds(req.userOrg.userId, orgId);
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

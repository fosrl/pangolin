import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import { ActionsEnum, userHasOrgAction } from "@server/auth/actions";
import { db } from "@server/db";
import { apiKeyActions } from "@server/db";
import { and, eq } from "drizzle-orm";

/**
 * Whether the request's API key may perform an action.
 *
 * An MCP OAuth token acts as its user, so it is checked exactly like the
 * dashboard checks that user (userHasOrgAction: their roles' actions and
 * their own in the org). The org is the one the route's access middleware
 * resolved (req.apiKeyOrg), so that middleware must come first. Routes with
 * no org are server-level: the dashboard has no actions there, so they pass
 * only when a server-level check already let the request through
 * (verifyApiKeyIsRoot, verifyApiKeyCanCreateOrg), and are refused otherwise.
 *
 * Use this in a handler that needs a second action on the integration API
 * (checkUserActionPermission needs a session user).
 */
export async function apiKeyHasAction(
    req: Request,
    action: ActionsEnum
): Promise<boolean> {
    if (!req.apiKey) return false;
    if (req.mcpOAuth) {
        const orgId = req.apiKeyOrg?.orgId;
        if (!orgId) return !!req.apiKeyServerLevel;
        return userHasOrgAction(req.mcpOAuth.userId, orgId, action);
    }
    const [actionRes] = await db
        .select()
        .from(apiKeyActions)
        .where(
            and(
                eq(apiKeyActions.apiKeyId, req.apiKey.apiKeyId),
                eq(apiKeyActions.actionId, action)
            )
        );
    return !!actionRes;
}

export function verifyApiKeyHasAction(action: ActionsEnum) {
    return async function (
        req: Request,
        res: Response,
        next: NextFunction
    ): Promise<any> {
        try {
            if (!req.apiKey) {
                return next(
                    createHttpError(
                        HttpCode.UNAUTHORIZED,
                        "API Key not authenticated"
                    )
                );
            }

            if (!(await apiKeyHasAction(req, action))) {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "Key does not have permission perform this action"
                    )
                );
            }

            return next();
        } catch (error) {
            logger.error("Error verifying key action access:", error);
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Error verifying key action access"
                )
            );
        }
    };
}

import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import { ActionsEnum } from "@server/auth/actions";
import { db } from "@server/db";
import { apiKeyActions } from "@server/db";
import { and, eq } from "drizzle-orm";

/**
 * Whether the request's API key may perform an action. An MCP OAuth token
 * acts as a user who is admin of every org it can reach (getApiKeyOrgRows
 * checks that), and admins hold every action; root-only routes still refuse
 * it (verifyApiKeyIsRoot). Use this in a handler that needs a second action
 * on the integration API (checkUserActionPermission needs a session user).
 */
export async function apiKeyHasAction(
    req: Request,
    action: ActionsEnum
): Promise<boolean> {
    if (!req.apiKey) return false;
    if (req.mcpOAuth) return true;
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

import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import { ActionsEnum } from "@server/auth/actions";
import { apiKeyHasAction } from "./verifyApiKeyHasAction";

/**
 * Allows setUserOrgRoles on the key, or both addUserRole and removeUserRole.
 */
export function verifyApiKeyCanSetUserOrgRoles() {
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

            // the shared check: an MCP client signed in as a user is checked
            // like that user in the dashboard
            if (await apiKeyHasAction(req, ActionsEnum.setUserOrgRoles)) {
                return next();
            }

            const hasAdd = await apiKeyHasAction(req, ActionsEnum.addUserRole);
            const hasRemove = await apiKeyHasAction(
                req,
                ActionsEnum.removeUserRole
            );

            if (hasAdd && hasRemove) {
                return next();
            }

            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Key does not have permission perform this action"
                )
            );
        } catch (error) {
            logger.error("Error verifying API key set user org roles:", error);
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Error verifying key action access"
                )
            );
        }
    };
}

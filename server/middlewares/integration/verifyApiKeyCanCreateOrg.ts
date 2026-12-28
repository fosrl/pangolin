import HttpCode from "@server/types/HttpCode";
import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";

/**
 * Creating an organization: a root API key, or an MCP client signed in as a
 * user (OAuth). In the dashboard any user can create an organization, so a
 * signed-in MCP user can too: createOrg applies the same rules to them as to
 * a dashboard session (flags.disable_user_create_org, Cloud plan limits) and
 * makes them the owner. Org-scoped API keys can't.
 */
export function verifyApiKeyCanCreateOrg(
    req: Request,
    res: Response,
    next: NextFunction
) {
    if (req.apiKey?.isRoot || req.mcpOAuth) {
        // a server-level route (see apiKeyHasAction)
        req.apiKeyServerLevel = true;
        return next();
    }
    return next(
        createHttpError(
            HttpCode.FORBIDDEN,
            req.apiKey
                ? "Key does not have root access"
                : "Key not authenticated"
        )
    );
}

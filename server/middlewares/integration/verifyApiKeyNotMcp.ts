import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";

/**
 * Refuses MCP clients (OAuth tokens and the dashboard assistant) on a route
 * that only real API keys may use, even when an MCP user could otherwise
 * pass its checks (e.g. a server admin on a root-only route). For routes
 * that would let an agent step outside its user's own access, such as
 * creating a dashboard session for another user.
 */
export function verifyApiKeyNotMcp(
    req: Request,
    res: Response,
    next: NextFunction
) {
    if (req.mcpOAuth) {
        return next(
            createHttpError(
                HttpCode.FORBIDDEN,
                "This operation isn't available to MCP clients. Use an API key."
            )
        );
    }
    return next();
}

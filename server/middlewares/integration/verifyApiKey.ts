import { verifyPassword } from "@server/auth/password";
import { apiKeys, db } from "@server/db";
import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import { eq } from "drizzle-orm";
import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import { users } from "@server/db";
import { verifyMcpAccessToken } from "@server/mcp/oauth/provider";
import { isAssistantToken } from "@server/mcp/oauth/assistantTokens";
import {
    isMcpAccessToken,
    isMcpLoopbackRequest
} from "@server/mcp/oauth/tokens";

export async function authenticateMcpAccessToken(
    req: Request,
    token: string
): Promise<boolean> {
    // the dashboard assistant's tokens only ever come over loopback
    if (isAssistantToken(token) && !isMcpLoopbackRequest(req)) return false;
    const principal = await verifyMcpAccessToken(token);
    if (!principal) return false;
    const [user] = await db
        .select({
            username: users.username,
            email: users.email,
            serverAdmin: users.serverAdmin
        })
        .from(users)
        .where(eq(users.userId, principal.userId))
        .limit(1);
    if (!user) return false;
    const userLabel = user.email || user.username;
    req.mcpOAuth = {
        ...principal,
        // the grant allows it and the user is still a server admin
        serverAdmin: principal.serverAdmin && !!user.serverAdmin,
        username: user.username,
        userLabel
    };
    req.apiKey = {
        apiKeyId: `mcp-oauth:${principal.grantId}`,
        name: `${principal.clientName || "MCP client"} (${userLabel})`,
        apiKeyHash: "",
        lastChars: "",
        createdAt: "",
        isRoot: false
    };
    return true;
}

export async function verifyApiKey(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const authHeader = req.headers["authorization"];

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "API key required")
            );
        }

        const key = authHeader.split(" ")[1]; // Get the token part after "Bearer"

        if (isMcpAccessToken(key)) {
            // MCP OAuth tokens only work through the MCP server
            if (!isMcpLoopbackRequest(req)) {
                return next(
                    createHttpError(
                        HttpCode.UNAUTHORIZED,
                        "MCP tokens can only be used with the MCP server"
                    )
                );
            }
            if (!(await authenticateMcpAccessToken(req, key))) {
                return next(
                    createHttpError(
                        HttpCode.UNAUTHORIZED,
                        "Invalid or expired MCP token"
                    )
                );
            }
            if (req.mcpOAuth!.readOnly && req.method !== "GET") {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "This MCP connection is read-only"
                    )
                );
            }
            return next();
        }

        const [apiKeyId, apiKeySecret] = key.split(".");

        const [apiKey] = await db
            .select()
            .from(apiKeys)
            .where(eq(apiKeys.apiKeyId, apiKeyId))
            .limit(1);

        if (!apiKey) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "Invalid API key")
            );
        }

        const secretHash = apiKey.apiKeyHash;
        const valid = await verifyPassword(apiKeySecret, secretHash);

        if (!valid) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "Invalid API key")
            );
        }

        req.apiKey = apiKey;

        return next();
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "An error occurred checking API key"
            )
        );
    }
}

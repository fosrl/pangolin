import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import createHttpError from "http-errors";
import { fromError } from "zod-validation-error";
import HttpCode from "@server/types/HttpCode";
import { response } from "@server/lib/response";
import logger from "@server/logger";
import {
    listUserMcpGrants,
    revokeUserMcpGrant,
    type UserMcpGrant
} from "@server/mcp/oauth/userGrants";

/*
 * The agents a user allowed to connect to the MCP server, in their profile
 * ("Connected agents"). Only for the signed-in user's own account
 * (verifyIsLoggedInUser on the route).
 */

const listParamsSchema = z.strictObject({ userId: z.string().min(1) });
const revokeParamsSchema = z.strictObject({
    userId: z.string().min(1),
    grantId: z.string().min(1)
});

export type ListUserMcpGrantsResponse = { grants: UserMcpGrant[] };

/** GET /user/:userId/mcp-grants */
export async function listUserMcpGrantsHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const params = listParamsSchema.safeParse(req.params);
    if (!params.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(params.error))
        );
    }
    try {
        const grants = await listUserMcpGrants(params.data.userId);
        return response<ListUserMcpGrantsResponse>(res, {
            data: { grants },
            success: true,
            error: false,
            message: "Connected agents retrieved",
            status: HttpCode.OK
        });
    } catch (e) {
        logger.error("Failed to list a user's MCP grants", e);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to list connected agents"
            )
        );
    }
}

/** DELETE /user/:userId/mcp-grant/:grantId */
export async function revokeUserMcpGrantHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const params = revokeParamsSchema.safeParse(req.params);
    if (!params.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(params.error))
        );
    }
    try {
        const revoked = await revokeUserMcpGrant(
            params.data.userId,
            params.data.grantId
        );
        if (!revoked) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "This agent isn't connected to your account"
                )
            );
        }
        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "Agent access revoked",
            status: HttpCode.OK
        });
    } catch (e) {
        logger.error("Failed to revoke an MCP grant", e);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to revoke the agent's access"
            )
        );
    }
}

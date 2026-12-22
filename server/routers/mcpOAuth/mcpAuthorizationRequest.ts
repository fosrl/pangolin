import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import { response } from "@server/lib/response";
import {
    McpAuthorizationRequestError,
    approveMcpAuthorizationRequest,
    denyMcpAuthorizationRequest,
    getMcpAuthorizationRequest,
    type McpAuthorizationRequestDetails
} from "@server/mcp/oauth/consent";

/**
 * The dashboard side of MCP OAuth: the consent page at
 * /auth/mcp/authorize/[requestId] reads a pending request and approves or
 * denies it as the signed-in user.
 */

const paramsSchema = z.strictObject({
    requestId: z.string().min(1).max(128)
});

const approveBodySchema = z.strictObject({
    readOnly: z.boolean().optional().default(false),
    serverAdmin: z.boolean().optional().default(false)
});

export type GetMcpAuthorizationRequestResponse = McpAuthorizationRequestDetails;
export type DecideMcpAuthorizationRequestResponse = { redirectUrl: string };

function fail(next: NextFunction, error: unknown, what: string) {
    if (error instanceof McpAuthorizationRequestError) {
        return next(createHttpError(HttpCode.BAD_REQUEST, error.message));
    }
    logger.error(`MCP OAuth: failed to ${what}`, error);
    return next(
        createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
    );
}

export async function getMcpAuthorizationRequestHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const parsed = paramsSchema.safeParse(req.params);
    if (!parsed.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(parsed.error))
        );
    }
    try {
        const data = await getMcpAuthorizationRequest(
            parsed.data.requestId,
            req.user!.userId
        );
        return response<GetMcpAuthorizationRequestResponse>(res, {
            data,
            success: true,
            error: false,
            message: "Authorization request retrieved",
            status: HttpCode.OK
        });
    } catch (e) {
        return fail(next, e, "load an authorization request");
    }
}

export async function approveMcpAuthorizationRequestHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(params.error))
        );
    }
    const body = approveBodySchema.safeParse(req.body ?? {});
    if (!body.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(body.error))
        );
    }
    try {
        const data = await approveMcpAuthorizationRequest(
            params.data.requestId,
            req.user!.userId,
            {
                readOnly: body.data.readOnly,
                serverAdmin: body.data.serverAdmin,
                signedInAt: req.session?.issuedAt ?? null
            }
        );
        return response<DecideMcpAuthorizationRequestResponse>(res, {
            data,
            success: true,
            error: false,
            message: "Authorization request approved",
            status: HttpCode.OK
        });
    } catch (e) {
        return fail(next, e, "approve an authorization request");
    }
}

export async function denyMcpAuthorizationRequestHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, fromError(params.error))
        );
    }
    try {
        const data = await denyMcpAuthorizationRequest(params.data.requestId);
        return response<DecideMcpAuthorizationRequestResponse>(res, {
            data,
            success: true,
            error: false,
            message: "Authorization request denied",
            status: HttpCode.OK
        });
    } catch (e) {
        return fail(next, e, "deny an authorization request");
    }
}

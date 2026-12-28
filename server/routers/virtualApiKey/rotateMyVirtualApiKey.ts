import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, orgs, users, virtualApiKeyResources } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { eq } from "drizzle-orm";
import config from "@server/lib/config";
import { sendEmail } from "@server/emails";
import IdentityApiKeyRotated from "@server/emails/templates/IdentityApiKeyRotated";
import {
    rotateUserVirtualApiKey,
    toPublicVirtualApiKey
} from "@server/lib/virtualApiKey";
import type { RotateMyVirtualApiKeyResponse } from "@server/routers/virtualApiKey/types";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { createStore } from "#dynamic/lib/rateLimitStore";

const ROTATE_WINDOW_MINUTES = 60;
const ROTATE_MAX = 10;

export const rotateMyVirtualApiKeyRateLimit = rateLimit({
    windowMs: ROTATE_WINDOW_MINUTES * 60 * 1000,
    max: ROTATE_MAX,
    keyGenerator: (req) => {
        const actor = req.user?.userId || ipKeyGenerator(req.ip || "");
        const orgId =
            typeof req.params.orgId === "string" ? req.params.orgId : "";
        return `rotateMyVirtualApiKey:${actor}:${orgId}`;
    },
    handler: (_req, _res, next) => {
        const message = `You can only rotate your API key ${ROTATE_MAX} times every ${ROTATE_WINDOW_MINUTES} minutes. Please try again later.`;
        return next(createHttpError(HttpCode.TOO_MANY_REQUESTS, message));
    },
    store: createStore()
});

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/my-virtual-api-keys/rotate",
    description:
        "Rotate the signed-in user's personal identity API key for the organization. The previous secret stops working immediately.",
    tags: [OpenAPITags.VirtualApiKey],
    request: {
        params: paramsSchema
    },
    responses: {
        200: {
            description: "Successful response"
        }
    }
});

async function sendRotatedEmail(params: {
    email: string;
    orgId: string;
}): Promise<void> {
    if (!config.getRawConfig().email) {
        return;
    }

    const [org] = await db
        .select({ name: orgs.name })
        .from(orgs)
        .where(eq(orgs.orgId, params.orgId))
        .limit(1);
    const orgName = org?.name || params.orgId;
    const keysUrl = `${config.getRawConfig().app.dashboard_url}/${params.orgId}/keys`;

    await sendEmail(IdentityApiKeyRotated({ orgName, keysUrl }), {
        to: params.email,
        from: config.getNoReplyEmail(),
        subject: `Your personal API key for ${orgName} was rotated`
    });
}

export async function rotateMyVirtualApiKey(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const userId = req.user?.userId;

        if (!userId) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
            );
        }

        if (orgId !== req.userOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        const [user] = await db
            .select()
            .from(users)
            .where(eq(users.userId, userId))
            .limit(1);

        if (!user) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `User with ID ${userId} not found`
                )
            );
        }

        const { key } = await rotateUserVirtualApiKey({ orgId, user });

        if (user.email) {
            // Best effort: the rotation already happened, so a mail failure
            // must not turn into an error response.
            sendRotatedEmail({ email: user.email, orgId }).catch((e) =>
                logger.error("Failed to send API key rotation email", e)
            );
        }

        const resourceRows = await db
            .select({ resourceId: virtualApiKeyResources.resourceId })
            .from(virtualApiKeyResources)
            .where(
                eq(virtualApiKeyResources.virtualApiKeyId, key.virtualApiKeyId)
            );

        return response<RotateMyVirtualApiKeyResponse>(res, {
            data: {
                virtualApiKey: {
                    ...toPublicVirtualApiKey(key, { includeSecret: true }),
                    resourceIds: resourceRows.map((row) => row.resourceId)
                }
            },
            success: true,
            error: false,
            message: "API key rotated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

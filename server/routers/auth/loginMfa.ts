import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import createHttpError from "http-errors";
import { fromError } from "zod-validation-error";
import { eq } from "drizzle-orm";
import { db, resources } from "@server/db";
import HttpCode from "@server/types/HttpCode";
import config from "@server/lib/config";
import logger from "@server/logger";
import { checkMfa, getMfaChallenge, mfaInputShape } from "@server/auth/mfa";
import { completePasswordLogin } from "@server/auth/loginSession";
import { UserType } from "@server/types/UserTypes";
import { logAccessAudit } from "#dynamic/lib/logAccessAudit";

// Finishes a login whose first factor was already accepted. It takes the
// token from that step rather than the password, so a login started on an
// org's own login domain can be finished on the dashboard.
const bodySchema = z
    .strictObject({
        ...mfaInputShape,
        mfaToken: z.string(),
        resourceGuid: z.string().optional()
    })
    .refine((body) => body.code || body.mfaCredential, {
        message: "A code or security key is required"
    });

export async function loginMfa(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const parsedBody = bodySchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const { resourceGuid, ...input } = parsedBody.data;

    try {
        const found = await getMfaChallenge(input.mfaToken);
        if (
            !found ||
            found.challenge.purpose !== "login" ||
            found.user.type !== UserType.Internal
        ) {
            return next(
                createHttpError(
                    HttpCode.UNAUTHORIZED,
                    "Your login has expired. Please log in again."
                )
            );
        }
        const { user, challenge } = found;

        const result = await checkMfa(
            user,
            input,
            "login",
            challenge.firstFactor
        );

        // "required" can't happen: the body always has a code or credential
        if (result.status !== "passed") {
            if (config.getRawConfig().app.log_failed_attempts) {
                logger.info(
                    `Two-factor verification failed. Email: ${user.email}. IP: ${req.ip}.`
                );
            }
            if (resourceGuid) {
                const [resource] = await db
                    .select({
                        resourceId: resources.resourceId,
                        orgId: resources.orgId
                    })
                    .from(resources)
                    .where(eq(resources.resourceGuid, resourceGuid))
                    .limit(1);
                if (resource) {
                    logAccessAudit({
                        orgId: resource.orgId,
                        resourceId: resource.resourceId,
                        action: false,
                        type: "login",
                        userAgent: req.headers["user-agent"],
                        requestIp: req.ip
                    });
                }
            }
            return next(
                createHttpError(
                    HttpCode.UNAUTHORIZED,
                    result.status === "failed"
                        ? result.message
                        : "Two-factor authentication required"
                )
            );
        }

        return await completePasswordLogin(req, res, user, result.method);
    } catch (e) {
        logger.error(e);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to authenticate user"
            )
        );
    }
}

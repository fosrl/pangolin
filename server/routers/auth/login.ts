import { db, resources } from "@server/db";
import { users } from "@server/db";
import HttpCode from "@server/types/HttpCode";
import response from "@server/lib/response";
import { eq, and } from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { checkMfa, hasStrongMfa, type MfaMethod } from "@server/auth/mfa";
import { completePasswordLogin } from "@server/auth/loginSession";
import config from "@server/lib/config";
import logger from "@server/logger";
import { verifyPassword } from "@server/auth/password";
import { verifySession } from "@server/auth/sessions/verifySession";
import { UserType } from "@server/types/UserTypes";
import { logAccessAudit } from "#dynamic/lib/logAccessAudit";
import { isResourceReauthRequired } from "#dynamic/lib/resourceSessionReauth";

export const loginBodySchema = z.strictObject({
    email: z.email().toLowerCase(),
    password: z.string(),
    code: z.string().optional(),
    mfaToken: z.string().optional(),
    resourceGuid: z.string().optional()
});

export type LoginBody = z.infer<typeof loginBodySchema>;

export type LoginResponse = {
    // a second factor is needed: finish with /auth/login/mfa
    codeRequested?: boolean;
    mfaToken?: string;
    mfaMethods?: MfaMethod[];
    emailVerificationRequired?: boolean;
    twoFactorSetupRequired?: boolean;
};

export async function login(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const { forceLogin } = req.query;
    const { session: existingSession } = await verifySession(
        req,
        forceLogin === "true"
    );
    if (
        existingSession &&
        !(await isReauthRequiredForLogin(
            existingSession.sessionId,
            req.body?.resourceGuid
        ))
    ) {
        return response<null>(res, {
            data: null,
            success: true,
            error: false,
            message: "Already logged in",
            status: HttpCode.OK
        });
    }

    const parsedBody = loginBodySchema.safeParse(req.body);

    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const { email, password, code, mfaToken, resourceGuid } = parsedBody.data;

    try {
        let resourceId: number | null = null;
        let orgId: string | null = null;
        if (resourceGuid) {
            const [resource] = await db
                .select()
                .from(resources)
                .where(eq(resources.resourceGuid, resourceGuid))
                .limit(1);

            if (!resource) {
                return next(
                    createHttpError(
                        HttpCode.NOT_FOUND,
                        `Resource with GUID ${resourceGuid} not found`
                    )
                );
            }

            resourceId = resource.resourceId;
            orgId = resource.orgId;
        }

        const existingUserRes = await db
            .select()
            .from(users)
            .where(
                and(eq(users.type, UserType.Internal), eq(users.email, email))
            );
        if (!existingUserRes || !existingUserRes.length) {
            if (config.getRawConfig().app.log_failed_attempts) {
                logger.info(
                    `Username or password incorrect. Email: ${email}. IP: ${req.ip}.`
                );
            }

            if (resourceId && orgId) {
                logAccessAudit({
                    orgId: orgId,
                    resourceId: resourceId,
                    action: false,
                    type: "login",
                    userAgent: req.headers["user-agent"],
                    requestIp: req.ip
                });
            }

            return next(
                createHttpError(
                    HttpCode.UNAUTHORIZED,
                    "Username or password is incorrect"
                )
            );
        }

        const existingUser = existingUserRes[0];

        const validPassword = await verifyPassword(
            password,
            existingUser.passwordHash!
        );
        if (!validPassword) {
            if (config.getRawConfig().app.log_failed_attempts) {
                logger.info(
                    `Username or password incorrect. Email: ${email}. IP: ${req.ip}.`
                );
            }

            if (resourceId && orgId) {
                logAccessAudit({
                    orgId: orgId,
                    resourceId: resourceId,
                    action: false,
                    type: "login",
                    userAgent: req.headers["user-agent"],
                    requestIp: req.ip
                });
            }

            return next(
                createHttpError(
                    HttpCode.UNAUTHORIZED,
                    "Username or password is incorrect"
                )
            );
        }

        if (
            existingUser.twoFactorSetupRequested &&
            !(await hasStrongMfa(existingUser))
        ) {
            return response<LoginResponse>(res, {
                data: { twoFactorSetupRequired: true },
                success: true,
                error: false,
                message: "Two-factor authentication setup required",
                status: HttpCode.ACCEPTED
            });
        }

        const mfa = await checkMfa(existingUser, { code, mfaToken }, "login");
        if (mfa.status === "required") {
            return response<LoginResponse>(res, {
                data: mfa.data,
                success: true,
                error: false,
                message: "Two-factor authentication required",
                status: HttpCode.ACCEPTED
            });
        }
        if (mfa.status === "failed") {
            if (config.getRawConfig().app.log_failed_attempts) {
                logger.info(
                    `Two-factor code incorrect. Email: ${email}. IP: ${req.ip}.`
                );
            }

            if (resourceId && orgId) {
                logAccessAudit({
                    orgId: orgId,
                    resourceId: resourceId,
                    action: false,
                    type: "login",
                    userAgent: req.headers["user-agent"],
                    requestIp: req.ip
                });
            }

            return next(createHttpError(HttpCode.UNAUTHORIZED, mfa.message));
        }

        return await completePasswordLogin(req, res, existingUser, mfa.method);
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

// An admin revoked this dashboard session's SSO access to the resource, so the
// user is logging in again from the resource auth page. Let the login go
// through (replacing the old session) instead of short-circuiting.
async function isReauthRequiredForLogin(
    sessionId: string,
    resourceGuid: unknown
): Promise<boolean> {
    if (typeof resourceGuid !== "string" || !resourceGuid) {
        return false;
    }

    const [resource] = await db
        .select({ resourceId: resources.resourceId })
        .from(resources)
        .where(eq(resources.resourceGuid, resourceGuid))
        .limit(1);

    if (!resource) {
        return false;
    }

    return await isResourceReauthRequired(sessionId, resource.resourceId);
}

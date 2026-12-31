import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { fromError } from "zod-validation-error";
import { z } from "zod";
import { db } from "@server/db";
import { User, users } from "@server/db";
import { eq } from "drizzle-orm";
import { response } from "@server/lib/response";
import { verifyPassword } from "@server/auth/password";
import {
    checkMfa,
    mfaInputShape,
    onMfaMethodRemoved,
    type MfaRequiredResponse
} from "@server/auth/mfa";
import logger from "@server/logger";
import { sendEmail } from "@server/emails";
import TwoFactorAuthNotification from "@server/emails/templates/TwoFactorAuthNotification";
import config from "@server/lib/config";
import { unauthorized } from "@server/auth/unauthorizedResponse";
import { UserType } from "@server/types/UserTypes";

export const disable2faBody = z.strictObject({
    password: z.string(),
    ...mfaInputShape
});

export type Disable2faBody = z.infer<typeof disable2faBody>;

export type Disable2faResponse = Partial<MfaRequiredResponse>;

export async function disable2fa(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const parsedBody = disable2faBody.safeParse(req.body);

    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const { password } = parsedBody.data;
    const user = req.user as User;

    if (user.type !== UserType.Internal) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "Two-factor authentication is not supported for external users"
            )
        );
    }

    try {
        const validPassword = await verifyPassword(
            password,
            user.passwordHash!
        );
        if (!validPassword) {
            return next(unauthorized());
        }

        if (!user.twoFactorEnabled) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Two-factor authentication is already disabled"
                )
            );
        }

        const mfa = await checkMfa(user, parsedBody.data, "manageMfa");
        if (mfa.status === "required") {
            return response<Disable2faResponse>(res, {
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
                    `Two-factor code incorrect. Email: ${user.email}. IP: ${req.ip}.`
                );
            }
            return next(createHttpError(HttpCode.BAD_REQUEST, mfa.message));
        }

        await db
            .update(users)
            .set({ twoFactorEnabled: false, twoFactorSecret: null })
            .where(eq(users.userId, user.userId));
        await onMfaMethodRemoved(user.userId);

        sendEmail(
            TwoFactorAuthNotification({
                email: user.email!, // email is not null because we are checking user.type
                enabled: false
            }),
            {
                to: user.email!,
                from: config.getRawConfig().email?.no_reply,
                subject: "Two-factor authentication disabled"
            }
        );

        return response<null>(res, {
            data: null,
            success: true,
            error: false,
            message: "Two-factor authentication disabled",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to disable two-factor authentication"
            )
        );
    }
}

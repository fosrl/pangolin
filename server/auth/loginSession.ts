import { Request, Response } from "express";
import { getRequestClientInfo } from "@server/auth/sessions/clientInfo";
import {
    createSession,
    generateSessionToken,
    invalidateSession,
    serializeSessionCookie,
    SESSION_COOKIE_NAME
} from "@server/auth/sessions/app";
import type { Session, User } from "@server/db";
import response from "@server/lib/response";
import config from "@server/lib/config";
import HttpCode from "@server/types/HttpCode";

/** Logs the user in: replaces the previous session and sets the cookie. */
export async function startLoginSession(
    req: Request,
    res: Response,
    userId: string,
    mfaMethod: Session["mfaMethod"]
): Promise<void> {
    // check for previous cookie value and expire it
    const previousCookie = req.cookies[SESSION_COOKIE_NAME];
    if (previousCookie) {
        await invalidateSession(previousCookie);
    }

    const token = generateSessionToken();
    const sess = await createSession(
        token,
        userId,
        getRequestClientInfo(req),
        mfaMethod
    );
    const isSecure = req.protocol === "https";
    res.appendHeader(
        "Set-Cookie",
        serializeSessionCookie(token, isSecure, new Date(sess.expiresAt))
    );
}

/** The end of a password login, once every factor has been accepted. */
export async function completePasswordLogin(
    req: Request,
    res: Response,
    user: User,
    mfaMethod: Session["mfaMethod"]
) {
    await startLoginSession(req, res, user.userId, mfaMethod);

    if (
        !user.emailVerified &&
        config.getRawConfig().flags?.require_email_verification
    ) {
        return response<{ emailVerificationRequired: boolean }>(res, {
            data: { emailVerificationRequired: true },
            success: true,
            error: false,
            message: "Email verification code sent",
            status: HttpCode.OK
        });
    }

    return response<null>(res, {
        data: null,
        success: true,
        error: false,
        message: "Logged in successfully",
        status: HttpCode.OK
    });
}

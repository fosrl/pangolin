import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import createHttpError from "http-errors";
import { fromError } from "zod-validation-error";
import { eq } from "drizzle-orm";
import { db, users, type User } from "@server/db";
import HttpCode from "@server/types/HttpCode";
import config from "@server/lib/config";
import response from "@server/lib/response";
import logger from "@server/logger";
import { UserType } from "@server/types/UserTypes";
import { verifyPassword } from "@server/auth/password";
import { unauthorized } from "@server/auth/unauthorizedResponse";
import { invalidateAllSessionsExceptCurrent } from "@server/auth/sessions/app";
import { getUserSecurityKeys } from "@server/auth/webauthn";
import {
    checkMfa,
    countBackupCodes,
    getMfaChallenge,
    getMfaMethods,
    mfaInputShape,
    onMfaMethodAdded,
    onMfaMethodRemoved,
    regenerateBackupCodes,
    startMfaSecurityKey,
    type MfaMethod,
    type MfaRequiredResponse
} from "@server/auth/mfa";
import { sendEmail } from "@server/emails";
import TwoFactorAuthNotification from "@server/emails/templates/TwoFactorAuthNotification";

// ---------------------------------------------------------------------------
// Steps of an open challenge. The token is the only credential, so these work
// before there is a session.
// ---------------------------------------------------------------------------

const challengeBodySchema = z.strictObject({ mfaToken: z.string() });

type OpenChallenge = NonNullable<Awaited<ReturnType<typeof getMfaChallenge>>>;

function challengeRoute(
    handle: (
        found: OpenChallenge & { offered: MfaMethod[] },
        res: Response,
        next: NextFunction
    ) => Promise<any>
) {
    return async (
        req: Request,
        res: Response,
        next: NextFunction
    ): Promise<any> => {
        const parsedBody = challengeBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }
        try {
            const found = await getMfaChallenge(parsedBody.data.mfaToken);
            if (!found) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "This verification request has expired. Please start over."
                    )
                );
            }
            const { offered } = await getMfaMethods(
                found.user,
                found.challenge.firstFactor
            );
            return await handle({ ...found, offered }, res, next);
        } catch (error) {
            logger.error(error);
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Failed to continue two-factor authentication"
                )
            );
        }
    };
}

export type GetMfaChallengeResponse = { mfaMethods: MfaMethod[] };

/** Lets the dashboard pick up a challenge started on an org's login domain. */
export const getMfaChallengeMethods = challengeRoute(async ({ offered }, res) =>
    response<GetMfaChallengeResponse>(res, {
        data: { mfaMethods: offered },
        success: true,
        error: false,
        message: "Two-factor methods retrieved successfully",
        status: HttpCode.OK
    })
);

export type StartMfaSecurityKeyResponse = Awaited<
    ReturnType<typeof startMfaSecurityKey>
>;

export const startMfaSecurityKeyChallenge = challengeRoute(
    async ({ challenge, offered }, res, next) => {
        if (!offered.includes("securityKey")) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Security keys can't be used here"
                )
            );
        }
        return response<StartMfaSecurityKeyResponse>(res, {
            data: await startMfaSecurityKey(challenge),
            success: true,
            error: false,
            message: "Authentication options generated",
            status: HttpCode.OK
        });
    }
);

// ---------------------------------------------------------------------------
// The logged-in user's own settings
// ---------------------------------------------------------------------------

export type GetMfaStatusResponse = {
    totpEnabled: boolean;
    securityKeyMfaEnabled: boolean;
    securityKeyCount: number;
    backupCodesRemaining: number;
};

export async function getMfaStatus(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const user = req.user as User;
        const [keys, backupCodesRemaining] = await Promise.all([
            getUserSecurityKeys(user.userId),
            countBackupCodes(user.userId)
        ]);
        return response<GetMfaStatusResponse>(res, {
            data: {
                totpEnabled: user.twoFactorEnabled,
                securityKeyMfaEnabled: user.securityKeyMfaEnabled,
                securityKeyCount: keys.length,
                backupCodesRemaining
            },
            success: true,
            error: false,
            message: "Two-factor settings retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

const authorizedBodyShape = { password: z.string(), ...mfaInputShape };

export type UpdateMfaResponse = {
    // set when the user had none, to be shown once
    backupCodes?: string[];
};

/**
 * A change to the user's own second factors: takes the password and, if they
 * have one already, a second factor.
 */
function mfaSettingRoute<T extends z.ZodRawShape>(
    shape: T,
    handle: (
        ctx: { user: User; req: Request; body: z.infer<z.ZodObject<T>> },
        res: Response,
        next: NextFunction
    ) => Promise<any>
) {
    const schema = z.strictObject({ ...authorizedBodyShape, ...shape });
    return async (
        req: Request,
        res: Response,
        next: NextFunction
    ): Promise<any> => {
        const parsedBody = schema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }
        const body = parsedBody.data as z.infer<
            z.ZodObject<typeof authorizedBodyShape>
        > &
            z.infer<z.ZodObject<T>>;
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
            if (!(await verifyPassword(body.password, user.passwordHash!))) {
                return next(unauthorized());
            }
            const mfa = await checkMfa(user, body, "manageMfa");
            if (mfa.status === "required") {
                return response<MfaRequiredResponse>(res, {
                    data: mfa.data,
                    success: true,
                    error: false,
                    message: "Two-factor authentication required",
                    status: HttpCode.ACCEPTED
                });
            }
            if (mfa.status === "failed") {
                return next(createHttpError(HttpCode.BAD_REQUEST, mfa.message));
            }
            return await handle({ user, req, body }, res, next);
        } catch (error) {
            logger.error(error);
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Failed to update two-factor authentication"
                )
            );
        }
    };
}

export function notifyMfaChanged(user: User, enabled: boolean): void {
    sendEmail(TwoFactorAuthNotification({ email: user.email!, enabled }), {
        to: user.email!,
        from: config.getNoReplyEmail(),
        subject: `Two-factor authentication ${enabled ? "enabled" : "disabled"}`
    }).catch((e) =>
        logger.error("Failed to send two-factor notification email", e)
    );
}

/** Everything that follows a second factor coming into effect. */
export async function afterMfaEnabled(
    user: User,
    sessionId: string
): Promise<string[] | undefined> {
    const backupCodes = await onMfaMethodAdded(user.userId);
    await invalidateAllSessionsExceptCurrent(user.userId, sessionId);
    notifyMfaChanged(user, true);
    return backupCodes;
}

/** Whether a security key is asked for after the password. */
export const updateSecurityKeyMfa = mfaSettingRoute(
    { enabled: z.boolean() },
    async ({ user, req, body }, res) => {
        await db
            .update(users)
            .set({ securityKeyMfaEnabled: body.enabled })
            .where(eq(users.userId, user.userId));

        let backupCodes: string[] | undefined;
        const hasKeys = (await getUserSecurityKeys(user.userId)).length > 0;
        // without a key nothing changes until one is registered
        if (hasKeys && body.enabled !== user.securityKeyMfaEnabled) {
            if (body.enabled) {
                backupCodes = await afterMfaEnabled(
                    user,
                    req.session.sessionId
                );
            } else {
                await onMfaMethodRemoved(user.userId);
                notifyMfaChanged(user, false);
            }
        }

        return response<UpdateMfaResponse>(res, {
            data: { backupCodes },
            success: true,
            error: false,
            message: "Two-factor settings updated successfully",
            status: HttpCode.OK
        });
    }
);

export type RegenerateBackupCodesResponse = { backupCodes: string[] };

/** Replaces all of the user's backup codes. */
export const regenerateMfaBackupCodes = mfaSettingRoute(
    {},
    async ({ user }, res, next) => {
        const { active } = await getMfaMethods(user);
        if (active.length === 0) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Backup codes need another two-factor method to be enabled"
                )
            );
        }
        return response<RegenerateBackupCodesResponse>(res, {
            data: { backupCodes: await regenerateBackupCodes(user.userId) },
            success: true,
            error: false,
            message: "Backup codes generated successfully",
            status: HttpCode.OK
        });
    }
);

import { NextFunction, Request, Response } from "express";
import { db } from "@server/db";
import { olms } from "@server/db";
import { eq } from "drizzle-orm";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import response from "@server/lib/response";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import logger from "@server/logger";
import { terminateOlm } from "../client/terminate";
import { OlmErrorCodes } from "./error";

const paramsSchema = z
    .object({
        userId: z.string(),
        olmId: z.string()
    })
    .strict();

// Blocks the user's own device in every org. This is separate from an org
// admin blocking the device's client in one org (clients.blocked).
export async function blockUserOlm(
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

        const { olmId } = parsedParams.data;

        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.olmId, olmId))
            .limit(1);

        if (!olm) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, `Device ${olmId} not found`)
            );
        }

        if (olm.blocked) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Device ${olmId} is already blocked`
                )
            );
        }

        await db
            .update(olms)
            .set({ blocked: true })
            .where(eq(olms.olmId, olmId));

        // Kick it off now if it is connected (a no-op when it is not).
        // Reconnecting fails because validateOlmSession refuses blocked olms.
        // Not awaited: terminateOlm waits a second before closing the socket.
        void terminateOlm(
            olm.clientId ?? 0,
            olm.olmId,
            OlmErrorCodes.TERMINATED_BLOCKED
        );

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "Device blocked successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to block device"
            )
        );
    }
}

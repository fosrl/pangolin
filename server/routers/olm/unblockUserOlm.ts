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

const paramsSchema = z
    .object({
        userId: z.string(),
        olmId: z.string()
    })
    .strict();

// Lifts only the user's own block; org admin blocks (clients.blocked) stay.
export async function unblockUserOlm(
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

        if (!olm.blocked) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Device ${olmId} is not blocked`
                )
            );
        }

        await db
            .update(olms)
            .set({ blocked: false })
            .where(eq(olms.olmId, olmId));

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "Device unblocked successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to unblock device"
            )
        );
    }
}

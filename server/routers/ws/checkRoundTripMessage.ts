import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    newts,
    primaryDb,
    roundTripMessageTracker,
    sites,
    userOrgs
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { and, eq } from "drizzle-orm";
import { OpenAPITags, registry } from "@server/openApi";

const checkRoundTripMessageParamsSchema = z
    .object({
        messageId: z
            .string()
            .transform(Number)
            .pipe(z.number().int().positive())
    })
    .strict();

// registry.registerPath({
//     method: "get",
//     path: "/ws/round-trip-message/{messageId}",
//     description:
//         "Check if a round trip message has been completed by checking the roundTripMessageTracker table",
//     tags: [OpenAPITags.WebSocket],
//     request: {
//         params: checkRoundTripMessageParamsSchema
//     },
// responses: {
// 200: {
// description: "Successful response",
// content: {
// "application/json": {
// schema: z.object({
// data: z.record(z.string(), z.any()).nullable(),
// success: z.boolean(),
// error: z.boolean(),
// message: z.string(),
// status: z.number()
// })
// }
// }
// }
// }
// });

export async function checkRoundTripMessage(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = checkRoundTripMessageParamsSchema.safeParse(
            req.params
        );
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { messageId } = parsedParams.data;

        const userId = req.user?.userId;
        if (!userId) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
            );
        }

        // Only members of the org whose site the message was sent to can read
        // it. Other orgs get the same 404 as a missing message.
        // Read from the primary: the completion is written by whichever
        // Pangolin handled the device's reply, and a lagging replica would keep
        // reporting it incomplete
        const [row] = await primaryDb
            .select({ message: roundTripMessageTracker })
            .from(roundTripMessageTracker)
            .innerJoin(
                newts,
                eq(newts.newtId, roundTripMessageTracker.wsClientId)
            )
            .innerJoin(sites, eq(sites.siteId, newts.siteId))
            .innerJoin(
                userOrgs,
                and(
                    eq(userOrgs.orgId, sites.orgId),
                    eq(userOrgs.userId, userId)
                )
            )
            .where(eq(roundTripMessageTracker.messageId, messageId))
            .limit(1);
        const message = row?.message;

        if (!message) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Message not found")
            );
        }

        return response(res, {
            data: {
                messageId: message.messageId,
                complete: message.complete,
                sentAt: message.sentAt,
                receivedAt: message.receivedAt,
                error: message.error
            },
            success: true,
            error: false,
            message: "Round trip message status retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

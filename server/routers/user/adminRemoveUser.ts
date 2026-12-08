import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, primaryDb } from "@server/db";
import { users, type Client } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import {
    cleanUpDeletedUserClients,
    detachUsers
} from "@server/lib/userDeletion";

const removeUserSchema = z.strictObject({
    userId: z.string()
});

export async function adminRemoveUser(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = removeUserSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { userId } = parsedParams.data;

        // get the user first
        const user = await db
            .select()
            .from(users)
            .where(eq(users.userId, userId));

        if (!user || user.length === 0) {
            return next(createHttpError(HttpCode.NOT_FOUND, "User not found"));
        }

        if (user[0].serverAdmin) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Cannot remove server admin"
                )
            );
        }

        // deleting the user cascades to their memberships, clients and
        // devices: detach them first so grants, billing usage and sites are
        // cleaned up like removing them from each org
        let deletedClients: Client[] = [];
        await db.transaction(async (trx) => {
            deletedClients = await detachUsers([userId], trx);
            await trx.delete(users).where(eq(users.userId, userId));
        });

        cleanUpDeletedUserClients(deletedClients);

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "User removed successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

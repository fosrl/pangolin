/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, orgs, resources } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import { fromError } from "zod-validation-error";
import logger from "@server/logger";
import { sendResourceOtpEmailDirect } from "@server/auth/resourceOtp";

// Called with a root API key by instances without SMTP (see
// email_relay in the private config) once they have checked that the
// address is on the resource's whitelist. Generates the code here and sends
// it over this instance's SMTP.

const paramsSchema = z.strictObject({
    resourceId: z.coerce.number().int().positive()
});

const bodySchema = z.strictObject({
    email: z.email().toLowerCase()
});

export async function sendWhitelistOtp(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const parsedParams = paramsSchema.safeParse(req.params);
    if (!parsedParams.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedParams.error).toString()
            )
        );
    }

    const parsedBody = bodySchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const { resourceId } = parsedParams.data;
    const { email } = parsedBody.data;

    try {
        const [row] = await db
            .select({ resourceName: resources.name, orgName: orgs.name })
            .from(resources)
            .innerJoin(orgs, eq(orgs.orgId, resources.orgId))
            .where(eq(resources.resourceId, resourceId))
            .limit(1);

        if (!row) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Resource not found")
            );
        }

        // Never relays, so a misconfigured main server can't loop.
        await sendResourceOtpEmailDirect(
            email,
            resourceId,
            row.resourceName,
            row.orgName
        );

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "One-time code sent",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(
            `Failed to send relayed resource OTP email. Resource ID: ${resourceId}.`,
            error
        );
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to send one-time code"
            )
        );
    }
}

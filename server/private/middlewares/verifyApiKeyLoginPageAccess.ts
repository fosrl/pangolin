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
import { db, loginPageOrg } from "@server/db";
import { and, eq } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { getFirstString } from "@server/lib/requestParams";

/**
 * Checks that the login page in the path belongs to the org in the path. Runs
 * after verifyApiKeyOrgAccess, which checks the key's access to that org.
 */
export async function verifyApiKeyLoginPageAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    try {
        const orgId = getFirstString(req.params.orgId);
        const loginPageId = Number(getFirstString(req.params.loginPageId));

        if (!orgId) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "Invalid organization ID")
            );
        }
        if (!Number.isInteger(loginPageId) || loginPageId <= 0) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "Invalid login page ID")
            );
        }

        const [row] = await db
            .select({ loginPageId: loginPageOrg.loginPageId })
            .from(loginPageOrg)
            .where(
                and(
                    eq(loginPageOrg.loginPageId, loginPageId),
                    eq(loginPageOrg.orgId, orgId)
                )
            )
            .limit(1);

        if (!row) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Login page with ID ${loginPageId} not found in organization ${orgId}`
                )
            );
        }

        return next();
    } catch (error) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Error verifying login page access"
            )
        );
    }
}

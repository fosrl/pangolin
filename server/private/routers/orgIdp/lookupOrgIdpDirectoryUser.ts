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
import { db, idp, idpOidcConfig, userOrgs, users } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { and, eq } from "drizzle-orm";
import { OpenAPITags, registry } from "@server/openApi";
import { idpExistsForOrg } from "@server/lib/idp/idpExistsForOrg";
import { resolveDirectoryUserByEmail } from "#private/lib/idp/resolveDirectoryUserByEmail";
import type { LookupOrgIdpDirectoryUserResponse } from "@server/routers/orgIdp/types";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty(),
    idpId: z.coerce.number<number>().int().positive()
});

const querySchema = z.strictObject({
    email: z.email().toLowerCase()
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/idp/{idpId}/directory-user",
    description:
        "Look up a user by email in the identity provider's directory with its API integration, to get the permanent user ID to add them to the organization with. Reads only, creates nothing.",
    tags: [OpenAPITags.OrgIdp],
    request: {
        params: paramsSchema,
        query: querySchema
    },
    responses: {}
});

export async function lookupOrgIdpDirectoryUser(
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

        const parsedQuery = querySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }

        const { orgId, idpId } = parsedParams.data;
        const { email } = parsedQuery.data;

        // works for org IdPs and global IdPs alike, like adding a user
        if (!(await idpExistsForOrg(idpId, orgId))) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "Identity provider not found in this organization"
                )
            );
        }

        const [idpRes] = await db
            .select()
            .from(idp)
            .innerJoin(idpOidcConfig, eq(idp.idpId, idpOidcConfig.idpId))
            .where(eq(idp.idpId, idpId))
            .limit(1);

        if (!idpRes) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "Identity provider not found in this organization"
                )
            );
        }

        const resolved = await resolveDirectoryUserByEmail(
            idpRes,
            orgId,
            email
        );
        if (!resolved.success) {
            const status =
                resolved.reason === "notFound"
                    ? HttpCode.NOT_FOUND
                    : resolved.reason === "failed"
                      ? HttpCode.BAD_GATEWAY
                      : HttpCode.BAD_REQUEST;
            return next(createHttpError(status, resolved.error));
        }

        const [member] = await db
            .select({ userId: users.userId })
            .from(users)
            .innerJoin(
                userOrgs,
                and(
                    eq(userOrgs.userId, users.userId),
                    eq(userOrgs.orgId, orgId)
                )
            )
            .where(
                and(
                    eq(users.idpId, idpId),
                    eq(users.username, resolved.user.username)
                )
            )
            .limit(1);

        return response<LookupOrgIdpDirectoryUserResponse>(res, {
            data: { ...resolved.user, alreadyInOrg: !!member },
            success: true,
            error: false,
            message: "Directory user found",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

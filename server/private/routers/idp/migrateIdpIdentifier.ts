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
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { isOrgIdentityProviderMode } from "@server/lib/idp/idpExistsForOrg";
import {
    applyIdpRekey,
    planIdpRekey,
    type IdpIdentifierMigrationResponse
} from "#private/lib/idpAPI/rekey";

const paramsSchema = z
    .object({
        idpId: z.coerce.number<number>().int().positive()
    })
    .strict();

const bodySchema = z.strictObject({
    dryRun: z.boolean().optional().default(false)
});

registry.registerPath({
    method: "post",
    path: "/idp/{idpId}/identifier-migration",
    description:
        "Move the users of a Google or Azure global IdP created before 1.28 from their email to the provider's immutable user ID, then identify users by that ID. Reads the directory through the API integration. With `dryRun`, returns what would change without writing anything.",
    tags: [OpenAPITags.GlobalIdp],
    request: {
        params: paramsSchema,
        body: {
            content: {
                "application/json": {
                    schema: bodySchema
                }
            }
        }
    },
    responses: {}
});

export async function migrateIdpIdentifier(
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

        const parsedBody = bodySchema.safeParse(req.body ?? {});
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { idpId } = parsedParams.data;
        const { dryRun } = parsedBody.data;

        if (isOrgIdentityProviderMode()) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Global IdPs are not available in the current identity provider mode, use the organization endpoint instead"
                )
            );
        }

        const result = dryRun
            ? await planIdpRekey(idpId)
            : await applyIdpRekey(idpId);

        return response<IdpIdentifierMigrationResponse>(res, {
            data: { dryRun, result },
            success: true,
            error: false,
            message: dryRun
                ? "Identifier migration preview computed"
                : "Identifier migration completed",
            status: HttpCode.OK
        });
    } catch (error) {
        if (createHttpError.isHttpError(error)) {
            return next(error);
        }
        logger.error(error);
        // directory failures come back as a `directoryError` result
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

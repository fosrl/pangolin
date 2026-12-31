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
import { db, devicePostureProfiles, orgs } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { enforcePaidFields } from "@server/lib/billing/paidFields";
import {
    POSTURE_KEYS,
    POSTURE_PLATFORMS,
    type DevicePosturePolicy
} from "@server/lib/devicePostureChecks";
import { getDevicePosturePolicy as loadPolicy } from "#private/lib/devicePosture";
import {
    orgParamsSchema,
    policyResponseSchema,
    updateBodySchema
} from "./validation";

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/device-posture",
    description:
        "Update what an organization requires of user devices before they can connect. Only the fields sent change; profiles replaces the whole list.",
    tags: [OpenAPITags.Org],
    request: {
        params: orgParamsSchema,
        body: {
            content: { "application/json": { schema: updateBodySchema } }
        }
    },
    responses: createApiSuccessResponses(policyResponseSchema)
});

export async function updateDevicePosturePolicy(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = updateBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const body = parsedBody.data;

        const current = await loadPolicy(orgId);
        if (!current) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Organization not found")
            );
        }

        // in a fixed order, so unchanged profiles compare equal
        if (body.profiles) {
            const sent = body.profiles;
            body.profiles = POSTURE_PLATFORMS.flatMap((platform) => {
                const profile = sent.find((p) => p.platform === platform);
                return profile
                    ? [
                          {
                              platform,
                              minOsVersion: profile.minOsVersion,
                              requirements: POSTURE_KEYS.filter((key) =>
                                  profile.requirements.includes(key)
                              )
                          }
                      ]
                    : [];
            });
        }

        const paidError = await enforcePaidFields(
            orgId,
            body as Record<string, unknown>,
            updateBodySchema,
            current
        );
        if (paidError) return next(paidError);

        const updated: DevicePosturePolicy = {
            enabled: body.enabled ?? current.enabled,
            profiles: body.profiles ?? current.profiles
        };

        if (updated.enabled && updated.profiles.length === 0) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Add at least one operating system, or no device could connect"
                )
            );
        }

        await db.transaction(async (trx) => {
            if (body.enabled !== undefined) {
                await trx
                    .update(orgs)
                    .set({ requireDevicePosture: body.enabled })
                    .where(eq(orgs.orgId, orgId));
            }
            if (body.profiles) {
                await trx
                    .delete(devicePostureProfiles)
                    .where(eq(devicePostureProfiles.orgId, orgId));
                if (body.profiles.length > 0) {
                    await trx.insert(devicePostureProfiles).values(
                        body.profiles.map((p) => ({
                            orgId,
                            platform: p.platform,
                            minOsVersion: p.minOsVersion,
                            requirements: JSON.stringify(p.requirements)
                        }))
                    );
                }
            }
        });

        // Nothing to push: every ping checks the policy, so connected devices
        // that no longer meet it are disconnected at their next one.

        return response<DevicePosturePolicy>(res, {
            data: updated,
            success: true,
            error: false,
            message: "Device posture policy updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

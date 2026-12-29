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
import { clients, currentFingerprint, db, olms, users } from "@server/db";
import { getUserDeviceName } from "@server/db/names";
import {
    POSTURE_KEYS,
    type TestDevicePostureResponse
} from "@server/lib/devicePostureChecks";
import { getAccessibleClientIds } from "@server/routers/client/accessibleClients";
import { and, eq, isNotNull } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import {
    evaluatePosture,
    failedChecks
} from "#private/lib/devicePostureEvaluate";
import { orgParamsSchema, profilesSchema } from "./validation";

const bodySchema = z.strictObject({ profiles: profilesSchema });

const querySchema = z.strictObject({
    limit: z.coerce
        .number<string>()
        .int()
        .min(0)
        .max(1000)
        .optional()
        .catch(20)
        .default(20)
        .openapi({
            type: "integer",
            default: 20,
            description:
                "Most blocked devices to list. blockedDevices always counts all of them."
        })
});

const text = z.string().nullable();

const testResponseSchema: z.ZodType<TestDevicePostureResponse> = z.object({
    totalDevices: z.number().int().openapi({
        description: "User devices that have reported their posture."
    }),
    blockedDevices: z.number().int().openapi({
        description:
            "How many of them wouldn't meet the profiles, from their last report."
    }),
    devices: z
        .array(
            z.object({
                clientId: z.number().int(),
                niceId: z.string(),
                name: z.string(),
                userId: text,
                username: text,
                userEmail: text,
                online: z.boolean(),
                agent: text,
                agentVersion: text,
                olmVersion: text,
                lastSeen: z.number().int().openapi({
                    description: "Epoch seconds when the device last reported."
                }),
                fingerprint: z.object({
                    platform: text,
                    osVersion: text,
                    kernelVersion: text,
                    arch: text,
                    deviceModel: text,
                    serialNumber: text,
                    username: text,
                    hostname: text
                }),
                failedChecks: z.array(
                    z.enum(["platform", "osVersion", ...POSTURE_KEYS])
                )
            })
        )
        .openapi({
            description:
                "The devices that would be blocked and what each one fails, up to limit. Only devices the caller can see."
        })
});

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/device-posture/test",
    description:
        "Count and list the user devices of an organization that a set of posture profiles would block, from what each device last reported. Changes nothing.",
    tags: [OpenAPITags.Org],
    request: {
        params: orgParamsSchema,
        query: querySchema,
        body: { content: { "application/json": { schema: bodySchema } } }
    },
    responses: createApiSuccessResponses(testResponseSchema)
});

export async function testDevicePosturePolicy(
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

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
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

        const { orgId } = parsedParams.data;
        const { profiles } = parsedBody.data;

        const devices = await db
            .select({
                client: clients,
                fingerprint: currentFingerprint,
                olm: {
                    agent: olms.agent,
                    agentVersion: olms.agentVersion,
                    version: olms.version
                },
                user: { username: users.username, email: users.email }
            })
            .from(clients)
            .innerJoin(
                currentFingerprint,
                eq(currentFingerprint.olmId, clients.olmId)
            )
            .innerJoin(olms, eq(olms.olmId, clients.olmId))
            .innerJoin(users, eq(users.userId, clients.userId))
            .where(
                and(
                    eq(clients.orgId, orgId),
                    isNotNull(clients.userId),
                    eq(clients.archived, false)
                )
            );

        const blocked = devices
            .map((device) => ({
                ...device,
                failed: failedChecks(
                    evaluatePosture(
                        profiles,
                        device.fingerprint,
                        device.fingerprint
                    )
                )
            }))
            .filter(({ failed }) => failed.length > 0);

        const accessible = new Set(await getAccessibleClientIds(req, orgId));
        const listed = blocked
            .filter(({ client }) => accessible.has(client.clientId))
            .slice(0, parsedQuery.data.limit);

        return response<TestDevicePostureResponse>(res, {
            data: {
                totalDevices: devices.length,
                blockedDevices: blocked.length,
                devices: listed.map(
                    ({ client, fingerprint, olm, user, failed }) => ({
                        clientId: client.clientId,
                        niceId: client.niceId,
                        name: getUserDeviceName(
                            fingerprint.deviceModel,
                            client.name
                        ),
                        userId: client.userId,
                        username: user.username,
                        userEmail: user.email,
                        online: client.online,
                        agent: olm.agent,
                        agentVersion: olm.agentVersion,
                        olmVersion: olm.version,
                        lastSeen: fingerprint.lastSeen,
                        fingerprint: {
                            platform: fingerprint.platform,
                            osVersion: fingerprint.osVersion,
                            kernelVersion: fingerprint.kernelVersion,
                            arch: fingerprint.arch,
                            deviceModel: fingerprint.deviceModel,
                            serialNumber: fingerprint.serialNumber,
                            username: fingerprint.username,
                            hostname: fingerprint.hostname
                        },
                        failedChecks: failed.map((check) => check.id)
                    })
                )
            },
            success: true,
            error: false,
            message: "Device posture test completed successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

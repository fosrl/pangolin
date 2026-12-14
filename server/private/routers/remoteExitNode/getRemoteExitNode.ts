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

import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { db, exitNodes } from "@server/db";
import { remoteExitNodes } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { GetRemoteExitNodeResponse } from "@server/routers/remoteExitNode/types";
import { OpenAPITags, registry } from "@server/openApi";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";

const getRemoteExitNodeSchema = z.strictObject({
    orgId: z.string().min(1),
    remoteExitNodeId: z.string().min(1)
});

const GetRemoteExitNodeResponseDataSchema = z.object({
    remoteExitNodeId: z.string(),
    dateCreated: z.string(),
    version: z.string().nullable(),
    exitNodeId: z.number().nullable(),
    name: z.string(),
    address: z.string(),
    endpoint: z.string(),
    online: z.boolean(),
    type: z.string().nullable()
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/remote-exit-node/{remoteExitNodeId}",
    description: "Get a remote exit node in the organization.",
    tags: [OpenAPITags.RemoteExitNode],
    request: {
        params: getRemoteExitNodeSchema
    },
    responses: createApiSuccessResponses(GetRemoteExitNodeResponseDataSchema)
});

async function query(remoteExitNodeId: string) {
    const [remoteExitNode] = await db
        .select({
            remoteExitNodeId: remoteExitNodes.remoteExitNodeId,
            dateCreated: remoteExitNodes.dateCreated,
            version: remoteExitNodes.version,
            exitNodeId: remoteExitNodes.exitNodeId,
            name: exitNodes.name,
            address: exitNodes.address,
            endpoint: exitNodes.endpoint,
            online: exitNodes.online,
            type: exitNodes.type
        })
        .from(remoteExitNodes)
        .innerJoin(
            exitNodes,
            eq(exitNodes.exitNodeId, remoteExitNodes.exitNodeId)
        )
        .where(eq(remoteExitNodes.remoteExitNodeId, remoteExitNodeId))
        .limit(1);
    return remoteExitNode;
}

export async function getRemoteExitNode(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = getRemoteExitNodeSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { remoteExitNodeId } = parsedParams.data;

        const remoteExitNode = await query(remoteExitNodeId);

        if (!remoteExitNode) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Remote exit node with ID ${remoteExitNodeId} not found`
                )
            );
        }

        return response<GetRemoteExitNodeResponse>(res, {
            data: remoteExitNode,
            success: true,
            error: false,
            message: "Remote exit node retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

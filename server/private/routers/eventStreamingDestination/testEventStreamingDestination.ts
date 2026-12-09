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
import { createApiResponseSchema } from "@server/lib/openapi/createApiResponseSchema";
import { requestTestEvent } from "#private/lib/logStreaming/requestTestEvent";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const bodySchema = z.strictObject({
    type: z.string().nonempty(),
    config: z.string().nonempty()
});

export type TestEventStreamingDestinationResponse = z.infer<
    typeof TestEventStreamingDestinationResponseDataSchema
>;

const TestEventStreamingDestinationResponseDataSchema = z.object({
    success: z.boolean(),
    error: z.string().optional()
});

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/event-streaming-destinations/test",
    description:
        "Send a test event to an event streaming destination config without saving it. The response says whether the destination accepted it.",
    tags: [OpenAPITags.EventStreamingDestination],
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
    responses: {
        200: {
            description: "Successful response",
            content: {
                "application/json": {
                    schema: createApiResponseSchema(
                        TestEventStreamingDestinationResponseDataSchema
                    )
                }
            }
        }
    }
});

export async function testEventStreamingDestination(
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

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const { type, config } = parsedBody.data;

        const result = await requestTestEvent(orgId, type, config);

        return response<TestEventStreamingDestinationResponse>(res, {
            data: result,
            success: true,
            error: false,
            message: result.success
                ? "Test event delivered"
                : "Test event was not delivered",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

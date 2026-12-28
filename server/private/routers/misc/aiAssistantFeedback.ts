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
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import HttpCode from "@server/types/HttpCode";
import { response as sendResponse } from "@server/lib/response";
import { build } from "@server/build";
import { getAiAssistantConfig } from "@server/lib/aiAssistant/settings";
import { recordMessageVote } from "#private/lib/aiAssistant/analytics";

const bodySchema = z.strictObject({
    messageId: z.string().regex(/^[\w-]{8,64}$/),
    // 1 thumbs up, -1 thumbs down, 0 takes the vote back
    vote: z.union([z.literal(-1), z.literal(0), z.literal(1)])
});

/** thumbs up/down on an "Ask Pangolin AI" answer, recorded in analytics */
export async function aiAssistantFeedback(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    // votes go to Pangolin Cloud's analytics
    if (build !== "saas" || !getAiAssistantConfig()) {
        return next(
            createHttpError(
                HttpCode.NOT_FOUND,
                "The AI assistant is not available"
            )
        );
    }

    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsed.error).toString()
            )
        );
    }

    // analytics failures are logged and never reach the user
    await recordMessageVote({
        messageId: parsed.data.messageId,
        userId: req.user!.userId,
        vote: parsed.data.vote
    });

    return sendResponse(res, {
        data: {},
        success: true,
        error: false,
        message: "Feedback recorded",
        status: HttpCode.OK
    });
}

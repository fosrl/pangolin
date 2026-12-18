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
import {
    generateId,
    pipeUIMessageStreamToResponse,
    stepCountIs,
    streamText,
    toUIMessageStream,
    type ModelMessage
} from "ai";
import { and, eq } from "drizzle-orm";
import { db, userOrgs } from "@server/db";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import {
    getAiAssistantConfig,
    getAiAssistantModel
} from "#private/lib/aiAssistant/model";
import {
    connectMcp,
    DOCS_EXCLUDED_TOOLS,
    WEBSITE_EXCLUDED_TOOLS
} from "#private/lib/aiAssistant/mcp";
import { getAiAssistantSystemPrompt } from "#private/lib/aiAssistant/prompt";
import {
    parseAnalyticsId,
    recordAssistantMessage,
    recordUserMessage
} from "#private/lib/aiAssistant/analytics";

export const AI_ASSISTANT_MAX_MESSAGES = 20;
export const AI_ASSISTANT_MAX_MESSAGE_CHARS = 4_000;

// Only the text of earlier turns is used. Tool calls and results from the
// browser are ignored, so a client can't feed the model fake tool output.
const partSchema = z.looseObject({
    type: z.string(),
    text: z.string().optional()
});

const bodySchema = z.object({
    messages: z
        .array(
            z.looseObject({
                id: z.string().max(64).optional(),
                role: z.enum(["user", "assistant"]),
                parts: z.array(partSchema).max(200)
            })
        )
        .min(1)
        .max(AI_ASSISTANT_MAX_MESSAGES),
    // dashboard page the user is on, e.g. /my-org/settings/sites
    path: z.string().max(500).optional(),
    // for analytics: one id per conversation, and the org the user is in
    threadId: z.string().max(64).optional(),
    orgId: z.string().max(64).optional()
});

/** the org, if the user really is a member of it */
async function memberOrgId(userId: string, orgId: string | undefined) {
    if (!orgId) return null;
    const [row] = await db
        .select({ orgId: userOrgs.orgId })
        .from(userOrgs)
        .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId)))
        .limit(1);
    return row?.orgId ?? null;
}

function textOf(parts: z.infer<typeof partSchema>[]) {
    return parts
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
}

export async function askAiAssistant(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const cfg = getAiAssistantConfig();
    if (!cfg) {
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

    const { messages: uiMessages, path } = parsed.data;
    const messages: ModelMessage[] = [];
    for (const m of uiMessages) {
        const text = textOf(m.parts).trim();
        if (text.length > AI_ASSISTANT_MAX_MESSAGE_CHARS) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Messages can be at most ${AI_ASSISTANT_MAX_MESSAGE_CHARS} characters`
                )
            );
        }
        if (text) messages.push({ role: m.role, content: text });
    }

    const last = messages.at(-1);
    if (!last || last.role !== "user") {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "The last message must be from the user"
            )
        );
    }
    const question = last.content as string;
    if (path) {
        last.content = `[Dashboard Context: ${JSON.stringify({ path })}]\n\n${question}`;
    }

    // analytics: store the question now and the answer when the stream ends
    const user = req.user!;
    const threadId = parseAnalyticsId(parsed.data.threadId);
    const questionId = parseAnalyticsId(uiMessages.at(-1)?.id);
    let saved: Promise<void> = Promise.resolve();
    if (threadId && questionId) {
        saved = memberOrgId(user.userId, parsed.data.orgId)
            .catch(() => null)
            .then((orgId) =>
                recordUserMessage({
                    threadId,
                    messageId: questionId,
                    content: question,
                    userId: user.userId,
                    userEmail: user.email ?? null,
                    orgId,
                    path
                })
            );
    }

    let model;
    try {
        model = getAiAssistantModel(cfg);
    } catch (e) {
        logger.error(`AI assistant: invalid model configuration: ${e}`);
        return next(
            createHttpError(
                HttpCode.SERVICE_UNAVAILABLE,
                "The AI assistant is not available"
            )
        );
    }

    const [docs, website] = await Promise.all([
        connectMcp(cfg.docs_mcp_url, DOCS_EXCLUDED_TOOLS),
        connectMcp(cfg.website_mcp_url, WEBSITE_EXCLUDED_TOOLS)
    ]);
    const docsAvailable = Object.keys(docs.tools).length > 0;
    const websiteAvailable = Object.keys(website.tools).length > 0;

    const tools = { ...docs.tools, ...website.tools };
    // get_pricing from the docs is only a fallback for the website's pricing tools
    if (websiteAvailable) delete tools.get_pricing;

    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        await Promise.all([docs.close(), website.close()]);
    };

    // stop generating (and paying for tokens) when the user closes the chat
    const abort = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) abort.abort();
        void close();
    });

    try {
        const result = streamText({
            model,
            stopWhen: stepCountIs(cfg.max_steps),
            tools,
            toolChoice: "auto",
            instructions: {
                role: "system",
                content: getAiAssistantSystemPrompt({
                    docs: {
                        available: docsAvailable,
                        instructions: docs.instructions
                    },
                    website: {
                        available: websiteAvailable,
                        instructions: website.instructions
                    }
                }),
                // the system prompt is identical across requests
                providerOptions: {
                    anthropic: { cacheControl: { type: "ephemeral" } }
                }
            },
            messages,
            abortSignal: abort.signal,
            onFinish: close,
            onAbort: close,
            onError({ error }) {
                logger.error(`AI assistant: ${error}`);
                void close();
            }
        });

        pipeUIMessageStreamToResponse({
            response: res,
            stream: toUIMessageStream({
                stream: result.stream,
                // gives the answer an id the browser can vote on
                originalMessages: [],
                generateMessageId: generateId,
                onEnd({ responseMessage }) {
                    if (!threadId) return;
                    saved = saved.then(() =>
                        recordAssistantMessage(threadId, responseMessage)
                    );
                },
                onError: () => "The assistant hit an error. Please try again."
            })
        });
    } catch (e) {
        logger.error(`AI assistant: ${e}`);
        await close();
        if (!res.headersSent) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "The assistant hit an error. Please try again."
                )
            );
        }
        res.end();
    }
}

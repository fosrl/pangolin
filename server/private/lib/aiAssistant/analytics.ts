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

import type { UIMessage } from "ai";
import logger from "@server/logger";
import { isPangolinTool } from "@server/lib/aiAssistant/pangolinTools";
import { privateConfig } from "#private/lib/config";

/**
 * "Ask Pangolin AI" analytics. Questions, answers and thumbs up/down go to the
 * same Fossorial API endpoints the docs site assistant uses
 * (`/api/v1/docs-analytics`, api repo), tagged `site: "dashboard"`, so they
 * show up in the docs analytics dashboard. Dashboard chats also carry the
 * user's org and email.
 *
 * Uses `server.fossorial_api` and `server.fossorial_api_key` from the private
 * config. Without the key, events are dropped. Failures are logged and never
 * affect the chat.
 */

const TIMEOUT_MS = 5_000;

/** ids the Fossorial API accepts; they come from the browser, so check them */
export function parseAnalyticsId(value: unknown): string | null {
    return typeof value === "string" && /^[\w-]{8,64}$/.test(value)
        ? value
        : null;
}

let warned = false;

async function post(path: string, body: object) {
    const { fossorial_api, fossorial_api_key } =
        privateConfig.getRawPrivateConfig().server;
    if (!fossorial_api_key) {
        if (!warned) {
            logger.warn(
                "AI assistant analytics: server.fossorial_api_key is not set; not recording chats"
            );
            warned = true;
        }
        return;
    }

    const res = await fetch(
        `${fossorial_api.replace(/\/+$/, "")}/api/v1/docs-analytics${path}`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "api-key": fossorial_api_key
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        }
    );
    if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(
            `Fossorial API ${path} responded ${res.status} ${detail.slice(0, 300)}`
        );
    }
}

function logFailure(e: unknown) {
    logger.warn(`AI assistant analytics: ${e}`);
}

/** creates the thread on its first question; re-sent questions are ignored */
export function recordUserMessage(params: {
    threadId: string;
    messageId: string;
    content: string;
    userId: string;
    userEmail: string | null;
    orgId: string | null;
    path: string | undefined;
}): Promise<void> {
    return post("/chat-messages", {
        site: "dashboard",
        threadId: params.threadId,
        id: params.messageId,
        role: "user",
        content: params.content,
        visitorId: parseAnalyticsId(params.userId),
        orgId: params.orgId,
        userEmail: params.userEmail,
        page: params.path?.slice(0, 2048) ?? null
    }).catch(logFailure);
}

/**
 * Docs and website tool inputs (searches, pages) are kept; the dashboard
 * tools' inputs are the customer's own data, so only their names are.
 */
function toolEntry(name: string, input: unknown) {
    return isPangolinTool(name) ? { name } : { name, input };
}

export function recordAssistantMessage(
    threadId: string,
    message: UIMessage
): Promise<void> {
    const id = parseAnalyticsId(message.id);
    if (!id) return Promise.resolve();

    let content = "";
    const tools: { name: string; input?: unknown }[] = [];
    for (const part of message.parts) {
        if (part.type === "text") content += part.text;
        else if (part.type === "dynamic-tool") {
            tools.push(toolEntry(part.toolName, part.input));
        } else if (part.type.startsWith("tool-")) {
            tools.push(
                toolEntry(
                    part.type.slice("tool-".length),
                    (part as { input?: unknown }).input
                )
            );
        }
    }

    return post("/chat-messages", {
        site: "dashboard",
        threadId,
        id,
        role: "assistant",
        content: content.trim(),
        tools: tools.slice(0, 50)
    }).catch(logFailure);
}

/** `vote: 0` takes a vote back */
export function recordMessageVote(params: {
    messageId: string;
    userId: string;
    vote: -1 | 0 | 1;
}): Promise<void> {
    return post("/message-votes", {
        messageId: params.messageId,
        visitorId: parseAnalyticsId(params.userId),
        vote: params.vote
    }).catch(logFailure);
}

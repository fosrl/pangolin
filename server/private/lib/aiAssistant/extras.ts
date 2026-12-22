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

import { build } from "@server/build";
import { connectMcp } from "@server/lib/aiAssistant/mcpClient";
import { getAiAssistantConfig } from "@server/lib/aiAssistant/settings";
import type {
    AssistantExtras,
    AssistantRequestInfo
} from "@server/lib/aiAssistant/extras";
import {
    parseAnalyticsId,
    recordAssistantMessage,
    recordUserMessage
} from "#private/lib/aiAssistant/analytics";

/** website tools left out (list_pages keeps the list short) */
const WEBSITE_EXCLUDED_TOOLS = ["list_pages"] as const;

/**
 * Pangolin Cloud's additions to the assistant: the website's MCP server
 * (pricing, plan features, articles), the email support pointer, and
 * analytics of the conversation. Enterprise has none of them.
 */
export async function loadAssistantExtras(
    info: AssistantRequestInfo
): Promise<AssistantExtras> {
    if (build !== "saas") {
        return {
            tools: {},
            removeTools: [],
            prompt: "",
            onAnswer: () => {},
            close: async () => {}
        };
    }

    const cfg = getAiAssistantConfig();
    const website = cfg
        ? await connectMcp(cfg.website_mcp_url, {
              excluded: WEBSITE_EXCLUDED_TOOLS
          })
        : { tools: {}, instructions: undefined, close: async () => {} };
    const websiteAvailable = Object.keys(website.tools).length > 0;

    // analytics: store the question now and the answer when the stream ends
    const threadId = parseAnalyticsId(info.threadId);
    const questionId = parseAnalyticsId(info.question?.id);
    let saved: Promise<void> = Promise.resolve();
    if (threadId && questionId && info.question) {
        saved = recordUserMessage({
            threadId,
            messageId: questionId,
            content: info.question.text,
            userId: info.userId,
            userEmail: info.userEmail,
            orgId: info.orgId,
            path: info.path
        });
    }

    const websiteGuidance =
        websiteAvailable && website.instructions
            ? `
Website guidance (sent by the website MCP server at https://pangolin.net/mcp). Follow it for pricing, paid features, price estimates, and website content. Where it conflicts with the rules above, the rules above win:
${website.instructions}
`
            : "";

    return {
        tools: website.tools,
        // get_pricing from the docs is only a fallback for the website's tools
        removeTools: websiteAvailable ? ["get_pricing"] : [],
        prompt: `- Pricing and plans are in scope: use the website tools for them.
- If you can't answer, the question is about their billing or account, or the problem needs a person to look at it, say so plainly and suggest the "Email support" button below the chat. Make clear that support replies by email and is not instant.
${websiteGuidance}`,
        onAnswer: (message) => {
            if (!threadId) return;
            saved = saved.then(() => recordAssistantMessage(threadId, message));
        },
        close: () => website.close()
    };
}

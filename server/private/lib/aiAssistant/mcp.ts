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

import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import logger from "@server/logger";

/**
 * The assistant's tools come from the public MCP servers of the docs
 * (docs.pangolin.net/mcp) and the website (pangolin.net/mcp), the same tools
 * the docs site assistant uses, so answers stay current without a deploy here.
 */

const CONNECT_TIMEOUT_MS = 5_000;

/**
 * Tools left out from each server; every other tool it offers is used, so new
 * tools reach the assistant without a deploy here, matching the server
 * instructions (which already arrive live and may mention them). `list_pages`
 * is left out to keep the list short.
 */
export const DOCS_EXCLUDED_TOOLS = ["list_pages"] as const;

export const WEBSITE_EXCLUDED_TOOLS = ["list_pages"] as const;

export type McpConnection = {
    tools: ToolSet;
    /** the server's instructions on how to use its tools */
    instructions?: string;
    close: () => Promise<void>;
};

/** last instructions seen per server, kept if a server is briefly unreachable */
const cachedInstructions = new Map<string, string>();

/**
 * Connects to an MCP server for one request. Close it when the response is
 * done. If the server is unreachable, returns no tools.
 */
export async function connectMcp(
    url: string,
    excluded: readonly string[]
): Promise<McpConnection> {
    let client: MCPClient | undefined;
    try {
        client = await createMCPClient({
            transport: { type: "http", url },
            clientName: "pangolin-dashboard-ask-ai",
            initializationOptions: { timeout: CONNECT_TIMEOUT_MS }
        });
        const all = await client.tools();
        const tools: ToolSet = {};
        for (const [name, t] of Object.entries(all)) {
            if (!excluded.includes(name)) tools[name] = t;
        }
        if (Object.keys(tools).length === 0) {
            throw new Error("no tools offered");
        }

        if (client.instructions) {
            cachedInstructions.set(url, client.instructions);
        }

        const connected = client;
        return {
            tools,
            instructions: cachedInstructions.get(url),
            close: () => connected.close().catch(() => {})
        };
    } catch (e) {
        logger.warn(`AI assistant: MCP server ${url} unavailable: ${e}`);
        await client?.close().catch(() => {});
        return {
            tools: {},
            instructions: cachedInstructions.get(url),
            close: async () => {}
        };
    }
}

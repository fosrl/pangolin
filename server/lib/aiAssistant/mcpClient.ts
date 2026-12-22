import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import logger from "@server/logger";

const CONNECT_TIMEOUT_MS = 5_000;

export type McpConnection = {
    tools: ToolSet;
    /** the server's instructions on how to use its tools */
    instructions?: string;
    close: () => Promise<void>;
};

/** last instructions seen per server, kept if a server is briefly unreachable */
const cachedInstructions = new Map<string, string>();

/**
 * Connects to an MCP server for one chat request; close it when the response
 * is done. Every tool the server offers is used except `excluded`, so new
 * tools reach the assistant without a change here. If the server is
 * unreachable, returns no tools.
 */
export async function connectMcp(
    url: string,
    options: {
        excluded?: readonly string[];
        headers?: Record<string, string>;
        clientName?: string;
    } = {}
): Promise<McpConnection> {
    let client: MCPClient | undefined;
    try {
        client = await createMCPClient({
            transport: { type: "http", url, headers: options.headers },
            clientName: options.clientName ?? "pangolin-dashboard-ask-ai",
            initializationOptions: { timeout: CONNECT_TIMEOUT_MS }
        });
        const all = await client.tools();
        const tools: ToolSet = {};
        for (const [name, t] of Object.entries(all)) {
            if (!options.excluded?.includes(name)) tools[name] = t;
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

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { APP_VERSION } from "@server/lib/consts";
import logger from "@server/logger";

/**
 * Docs tools passed through from the public docs MCP server
 * (docs.pangolin.net/mcp), so an agent connected to Pangolin can look up how
 * features work without a second connection. Their names, descriptions and
 * schemas come from the docs server, so they stay current without a deploy.
 * When the docs server can't be reached (offline installs), they are left out.
 */

/** docs server tool name -> name offered here */
const PASSED_THROUGH: Record<string, string> = {
    search_docs: "search_docs",
    read_page: "read_docs_page"
};

const LIST_TTL_MS = 10 * 60_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const TIMEOUT_MS = 8_000;

export type DocsTools = {
    list(): Promise<Tool[]>;
    has(name: string): boolean;
    call(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
};

export function createDocsTools(url: string): DocsTools {
    let client: Client | undefined;
    let connecting: Promise<Client> | undefined;
    let cached: { tools: Tool[]; at: number } | undefined;
    let failedAt = 0;

    async function getClient(): Promise<Client> {
        if (client) return client;
        if (!connecting) {
            connecting = (async () => {
                const c = new Client({
                    name: "pangolin-mcp",
                    version: APP_VERSION
                });
                await c.connect(
                    new StreamableHTTPClientTransport(new URL(url)),
                    {
                        timeout: TIMEOUT_MS
                    }
                );
                client = c;
                return c;
            })().finally(() => {
                connecting = undefined;
            });
        }
        return connecting;
    }

    async function reset() {
        const c = client;
        client = undefined;
        await c?.close().catch(() => {});
    }

    return {
        async list() {
            if (cached && Date.now() - cached.at < LIST_TTL_MS) {
                return cached.tools;
            }
            if (Date.now() - failedAt < RETRY_AFTER_FAILURE_MS) {
                return cached?.tools ?? [];
            }
            try {
                const c = await getClient();
                const { tools } = await c.listTools(undefined, {
                    timeout: TIMEOUT_MS
                });
                const offered = tools
                    .filter((t) => t.name in PASSED_THROUGH)
                    .map((t) => ({
                        ...t,
                        name: PASSED_THROUGH[t.name],
                        description: `[Pangolin docs] ${t.description ?? ""}`,
                        annotations: {
                            ...t.annotations,
                            readOnlyHint: true,
                            openWorldHint: true
                        }
                    }));
                cached = { tools: offered, at: Date.now() };
                return offered;
            } catch (e) {
                failedAt = Date.now();
                await reset();
                logger.debug(`MCP: docs server ${url} unavailable: ${e}`);
                return cached?.tools ?? [];
            }
        },
        has(name) {
            return Object.values(PASSED_THROUGH).includes(name);
        },
        async call(name, args) {
            const upstream = Object.entries(PASSED_THROUGH).find(
                ([, local]) => local === name
            )?.[0];
            if (!upstream) {
                return {
                    content: [{ type: "text", text: `Unknown tool: ${name}` }],
                    isError: true
                };
            }
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const c = await getClient();
                    return (await c.callTool(
                        { name: upstream, arguments: args },
                        undefined,
                        { timeout: TIMEOUT_MS * 2 }
                    )) as CallToolResult;
                } catch (e) {
                    await reset();
                    if (attempt === 1) {
                        return {
                            content: [
                                {
                                    type: "text",
                                    text: `The Pangolin docs couldn't be reached (${(e as Error).message}). See https://docs.pangolin.net instead.`
                                }
                            ],
                            isError: true
                        };
                    }
                }
            }
            throw new Error("unreachable");
        }
    };
}

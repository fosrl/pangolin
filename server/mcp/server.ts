import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
    CallToolRequestSchema,
    GetPromptRequestSchema,
    ListPromptsRequestSchema,
    ListToolsRequestSchema,
    type CallToolResult,
    type Tool
} from "@modelcontextprotocol/sdk/types.js";
import { fromError } from "zod-validation-error";
import { build } from "@server/build";
import { APP_VERSION } from "@server/lib/consts";
import logger from "@server/logger";
import { ApiError, restrictApiCaller } from "./apiCaller";
import { filterTools, type PreparedTool, type ToolFilter } from "./registry";
import type { ToolContext } from "./tool";
import { MCP_PROMPTS, renderPrompt } from "./prompts";
import type { DocsTools } from "./docs";

export type McpServerOptions = {
    tools: readonly PreparedTool[];
    filter: ToolFilter;
    ctx: ToolContext;
    instructions: string;
    docs?: DocsTools;
};

/** One MCP server per HTTP request (stateless Streamable HTTP). */
export function createMcpServer(options: McpServerOptions): Server {
    const server = new Server(
        { name: "pangolin", title: "Pangolin", version: APP_VERSION },
        {
            capabilities: { tools: {}, prompts: {} },
            instructions: options.instructions
        }
    );

    const tools = filterTools(options.tools, options.filter);
    const byName = new Map(tools.map((t) => [t.tool.name, t]));

    server.setRequestHandler(ListToolsRequestSchema, async () => {
        const list: Tool[] = tools.map(({ tool, jsonSchema }) => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: jsonSchema as Tool["inputSchema"],
            annotations: {
                title: tool.title,
                readOnlyHint: tool.kind === "read",
                destructiveHint: tool.kind === "destructive",
                idempotentHint: tool.idempotent ?? tool.kind === "read",
                openWorldHint: false
            }
        }));
        if (options.docs) {
            list.push(...(await options.docs.list()));
        }
        return { tools: list };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name } = request.params;
        const args = (request.params.arguments ?? {}) as Record<
            string,
            unknown
        >;

        const prepared = byName.get(name);
        if (!prepared) {
            if (options.docs?.has(name)) {
                return (await options.docs.call(name, args)) as CallToolResult;
            }
            if (options.tools.some((t) => t.tool.name === name)) {
                return errorResult(
                    options.filter.readOnly
                        ? `${name} changes data, and this connection is read-only.`
                        : `${name} is turned off on this server.`
                );
            }
            if (options.ctx.unavailableTools?.includes(name)) {
                return errorResult(notOnThisEdition(name));
            }
            return errorResult(`Unknown tool: ${name}`);
        }

        const parsed = prepared.schema.safeParse(args);
        if (!parsed.success) {
            return errorResult(
                `Invalid input: ${fromError(parsed.error).toString()}`
            );
        }

        const ctx: ToolContext = {
            ...options.ctx,
            api: prepared.tool.callsAnyOperation
                ? options.ctx.api
                : restrictApiCaller(
                      options.ctx.api,
                      [
                          ...prepared.tool.operations,
                          ...(prepared.tool.optionalOperations ?? []).filter(
                              (op) => options.ctx.catalog.has(op)
                          )
                      ],
                      prepared.tool.name
                  )
        };

        try {
            const result = await prepared.tool.run(parsed.data, ctx, args);
            return okResult(result);
        } catch (e) {
            return errorResult(describeError(e));
        }
    });

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
        prompts: MCP_PROMPTS.map((p) => ({
            name: p.name,
            title: p.title,
            description: p.description,
            arguments: p.arguments
        }))
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
        return renderPrompt(
            request.params.name,
            (request.params.arguments ?? {}) as Record<string, string>
        );
    });

    return server;
}

function okResult(result: unknown): CallToolResult {
    const text =
        typeof result === "string"
            ? result
            : JSON.stringify(result ?? { ok: true }, null, 2);
    return { content: [{ type: "text", text }] };
}

/** for a tool whose routes this build doesn't serve (a paid feature) */
export function notOnThisEdition(name: string): string {
    return build === "oss"
        ? `${name} is a paid feature: it needs Pangolin Enterprise Edition or Pangolin Cloud, and this server runs the Community Edition. Nothing was changed. Tell the user; they can do it after upgrading (https://pangolin.net/pricing).`
        : `${name} isn't available on this server's edition (${build}). Nothing was changed.`;
}

function errorResult(message: string): CallToolResult {
    return { content: [{ type: "text", text: message }], isError: true };
}

function forbiddenHint(message: string): string {
    return /paid feature|licen[sc]e|subscription|\bplan\b/i.test(message)
        ? ""
        : " This is about access, not the license or plan: the API key or user may lack this permission or access to this organization (see get_context).";
}

export function describeError(e: unknown): string {
    if (e instanceof ApiError) {
        const hint =
            e.status === 401
                ? " The API key was rejected."
                : e.status === 403
                  ? forbiddenHint(e.message)
                  : e.status === 404
                    ? " Check the ID; list the items first to find it."
                    : e.status === 429
                      ? " Rate limited: wait and retry."
                      : "";
        return `Pangolin API error ${e.status} (${e.op}): ${e.message}.${hint}`;
    }
    if (e instanceof Error) {
        if (!(e as any).expose) {
            logger.debug(`MCP tool error: ${e.stack ?? e.message}`);
        }
        return e.message;
    }
    return String(e);
}

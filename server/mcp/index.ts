import { Router, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { eq } from "drizzle-orm";
import { apiKeyActions, apiKeyOrg, db } from "@server/db";
import config from "@server/lib/config";
import logger from "@server/logger";
import { verifyApiKey } from "@server/middlewares";
import { createLoopbackApiCaller, type ApiCaller } from "./apiCaller";
import { createDocsTools, type DocsTools } from "./docs";
import { buildInstructions } from "./instructions";
import { buildOperationCatalog, type OperationCatalog } from "./operations";
import { prepareTools, type PreparedTool } from "./registry";
import { createMcpServer } from "./server";
import type { McpKeyInfo } from "./tool";
import { ALL_TOOLS } from "./tools";

/**
 * The MCP server, served by the integration API at POST /v1/mcp. Agents
 * authenticate with an integration API key (`Authorization: Bearer <key>`),
 * so the key's organizations and actions decide what they can do. OAuth can
 * be added later in front of the same tools.
 *
 * Options per connection, as query parameters on the URL:
 * - `readonly=true`: only tools that read are offered.
 * - `generic=false`: leave out the generic API tools (when the server allows them).
 */
export function createMcpRouter(options: {
    /** the integration API's authenticated router, to see which routes exist */
    integrationRouter: Router;
    /** where the tools send API calls; defaults to this server's integration API */
    apiBaseUrl?: string;
    /** replaces the loopback caller (tests, or a dashboard assistant) */
    createApiCaller?: (req: Request) => ApiCaller;
    /** overrides mcp.docs_tools (tests turn it off to stay offline) */
    docsTools?: boolean;
}): Router {
    const router = Router();
    const mcpConfig = config.getRawConfig().mcp;

    // built on the first request, once every router module has registered
    // its routes and OpenAPI paths
    let prepared: {
        catalog: OperationCatalog;
        tools: PreparedTool[];
        unavailable: string[];
    } | null = null;
    const prepare = () => {
        if (!prepared) {
            const catalog = buildOperationCatalog(options.integrationRouter);
            const tools = prepareTools(ALL_TOOLS, catalog);
            const offered = new Set(tools.map((t) => t.tool.name));
            prepared = {
                catalog,
                tools,
                unavailable: ALL_TOOLS.map((t) => t.name).filter(
                    (n) => !offered.has(n)
                )
            };
            logger.debug(
                `MCP: ${prepared.tools.length} tools over ${catalog.all().length} API operations`
            );
        }
        return prepared;
    };

    const docs: DocsTools | undefined =
        (options.docsTools ?? mcpConfig.docs_tools)
            ? createDocsTools(mcpConfig.docs_mcp_url)
            : undefined;

    const apiBaseUrl =
        options.apiBaseUrl ??
        `http://127.0.0.1:${config.getRawConfig().server.integration_port}/v1`;

    router.post("/mcp", verifyApiKey, async (req: Request, res: Response) => {
        try {
            const { catalog, tools, unavailable } = prepare();
            const key = await loadKeyInfo(req);
            const readOnly = flag(req, "readonly", false);
            const genericApiTools =
                mcpConfig.generic_api_tools && flag(req, "generic", true);

            const api =
                options.createApiCaller?.(req) ??
                createLoopbackApiCaller({
                    baseUrl: apiBaseUrl,
                    authorization: req.headers.authorization!,
                    forwardedFor: req.ip
                });

            const server = createMcpServer({
                tools,
                filter: { readOnly, genericApiTools },
                ctx: {
                    api,
                    key,
                    readOnly,
                    catalog,
                    dashboardUrl: dashboardUrl(),
                    unavailableTools: unavailable
                },
                instructions: buildInstructions({
                    readOnly,
                    genericApiTools,
                    docsTools: !!docs,
                    missingPaidTools: unavailable.length > 0
                }),
                docs
            });

            // stateless: a new server and transport per request, so any node
            // can serve any request and nothing is kept between them
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true
            });
            res.on("close", () => {
                void transport.close();
                void server.close();
            });
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (e) {
            logger.error(`MCP request failed: ${e}`);
            if (!res.headersSent) {
                res.status(500).json({
                    jsonrpc: "2.0",
                    error: { code: -32603, message: "Internal server error" },
                    id: null
                });
            }
        }
    });

    // no server-sent event streams or sessions in stateless mode
    const notAllowed = (_req: Request, res: Response) => {
        res.status(405)
            .set("Allow", "POST")
            .json({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Method not allowed." },
                id: null
            });
    };
    router.get("/mcp", notAllowed);
    router.delete("/mcp", notAllowed);

    return router;
}

/** `?readonly=true`, `?readonly=1`... */
function flag(req: Request, name: string, fallback: boolean): boolean {
    const raw = req.query[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== "string" || value === "") return fallback;
    return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function dashboardUrl(): string {
    return (config.getRawConfig().app.dashboard_url ?? "").replace(/\/+$/, "");
}

async function loadKeyInfo(req: Request): Promise<McpKeyInfo> {
    const apiKey = req.apiKey!;
    const [orgs, actions] = await Promise.all([
        apiKey.isRoot
            ? Promise.resolve([])
            : db
                  .select({ orgId: apiKeyOrg.orgId })
                  .from(apiKeyOrg)
                  .where(eq(apiKeyOrg.apiKeyId, apiKey.apiKeyId)),
        db
            .select({ actionId: apiKeyActions.actionId })
            .from(apiKeyActions)
            .where(eq(apiKeyActions.apiKeyId, apiKey.apiKeyId))
    ]);
    return {
        apiKeyId: apiKey.apiKeyId,
        name: apiKey.name,
        isRoot: apiKey.isRoot,
        orgIds: orgs.map((o) => o.orgId),
        actions: actions.map((a) => a.actionId).sort()
    };
}

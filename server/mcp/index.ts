import {
    Router,
    type NextFunction,
    type Request,
    type Response
} from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { eq } from "drizzle-orm";
import { apiKeyActions, apiKeyOrg, db } from "@server/db";
import config from "@server/lib/config";
import {
    INTEGRATION_API_DASHBOARD_PATH,
    INTEGRATION_API_STANDALONE_PATH
} from "@server/lib/integrationApiPaths";
import logger from "@server/logger";
import { verifyApiKey } from "@server/middlewares";
import { authenticateMcpAccessToken } from "@server/middlewares/integration/verifyApiKey";
import { listUserAdminOrgIds } from "./oauth/adminOrgs";
import {
    MCP_DASHBOARD_PATH,
    MCP_STANDALONE_PATH,
    mcpResourceUrl,
    protectedResourceMetadataUrl
} from "./oauth/urls";
import {
    isMcpAccessToken,
    mcpLoopbackHeaders,
    SCOPE_FULL
} from "./oauth/tokens";
import { createLoopbackApiCaller, type ApiCaller } from "./apiCaller";
import { createDocsTools, type DocsTools } from "./docs";
import { buildInstructions } from "./instructions";
import { buildOperationCatalog, type OperationCatalog } from "./operations";
import { prepareTools, type PreparedTool } from "./registry";
import { createMcpServer } from "./server";
import type { McpKeyInfo } from "./tool";
import { ALL_TOOLS } from "./tools";

/**
 * The MCP server, served by the integration API at POST <api>/mcp (both
 * /api/v1/integration/mcp on the dashboard domain and /v1/mcp on the separate
 * integration API port). Agents authenticate with an integration API key
 * (`Authorization: Bearer <key>`), so the key's organizations and actions
 * decide what they can do, or with an OAuth token from Pangolin's own OAuth
 * server (oauth/), which acts as the user who approved it in every org where
 * that user is admin.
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

    const apiBaseUrl = options.apiBaseUrl ?? loopbackApiBaseUrl();

    router.post("/mcp", authenticate, async (req: Request, res: Response) => {
        try {
            const { catalog, tools, unavailable } = prepare();
            const key = await loadKeyInfo(req, res);
            // a read-only OAuth authorization can't be widened per connection
            const readOnly =
                flag(req, "readonly", false) || !!req.mcpOAuth?.readOnly;
            const genericApiTools =
                mcpConfig.generic_api_tools && flag(req, "generic", true);

            const api =
                options.createApiCaller?.(req) ??
                createLoopbackApiCaller({
                    baseUrl: apiBaseUrl,
                    authorization: req.headers.authorization!,
                    forwardedFor: req.ip,
                    // lets the integration API accept the OAuth token
                    headers: req.mcpOAuth ? mcpLoopbackHeaders() : undefined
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

async function authenticate(req: Request, res: Response, next: NextFunction) {
    const challenge = (error?: string) => {
        const mcpPath = req.originalUrl.startsWith(MCP_STANDALONE_PATH)
            ? MCP_STANDALONE_PATH
            : MCP_DASHBOARD_PATH;
        const metadata = protectedResourceMetadataUrl(
            mcpResourceUrl(req, mcpPath)
        );
        res.setHeader(
            "WWW-Authenticate",
            `Bearer resource_metadata="${metadata}", scope="${SCOPE_FULL}"` +
                (error ? `, error="${error}"` : "")
        );
    };

    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (isMcpAccessToken(token)) {
        try {
            if (await authenticateMcpAccessToken(req, token)) {
                // the user must still be admin somewhere (an org, or the
                // server with server admin access); if not, the client
                // should sign in again (and the consent page will refuse)
                const orgIds = await listUserAdminOrgIds(req.mcpOAuth!.userId);
                if (orgIds.length > 0 || req.mcpOAuth!.serverAdmin) {
                    res.locals.mcpAdminOrgIds = orgIds;
                    return next();
                }
            }
        } catch (e) {
            return next(e);
        }
        challenge("invalid_token");
        return res.status(401).json({
            jsonrpc: "2.0",
            error: { code: -32001, message: "Invalid or expired token" },
            id: null
        });
    }

    return verifyApiKey(req, res, (err?: any) => {
        if (err && err.status === 401)
            challenge(token ? "invalid_token" : undefined);
        next(err);
    });
}

async function loadKeyInfo(req: Request, res: Response): Promise<McpKeyInfo> {
    const oauth = req.mcpOAuth;
    if (oauth) {
        return {
            apiKeyId: req.apiKey!.apiKeyId,
            name: req.apiKey!.name,
            isRoot: false,
            serverAdmin: oauth.serverAdmin,
            orgIds:
                (res.locals.mcpAdminOrgIds as string[] | undefined) ??
                (await listUserAdminOrgIds(oauth.userId)),
            actions: [],
            user: {
                userId: oauth.userId,
                label: oauth.userLabel,
                clientName: oauth.clientName
            }
        };
    }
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

/**
 * Where MCP tools send their API calls: the integration API on the dashboard
 * API server, or on its own port when it isn't served from the dashboard
 * domain (flags.disable_integration_api_on_dashboard).
 */
export function loopbackApiBaseUrl(): string {
    const { server, flags } = config.getRawConfig();
    if (flags?.disable_integration_api_on_dashboard) {
        return `http://127.0.0.1:${server.integration_port}${INTEGRATION_API_STANDALONE_PATH}`;
    }
    return `http://127.0.0.1:${server.external_port}${INTEGRATION_API_DASHBOARD_PATH}`;
}

/**
 * This server's own MCP endpoint over loopback, for the dashboard assistant,
 * or null when MCP is off or the integration API isn't served.
 */
export function loopbackMcpUrl(): string | null {
    const { mcp, flags } = config.getRawConfig();
    if (!mcp.enabled) return null;
    if (
        flags?.disable_integration_api_on_dashboard &&
        !flags?.enable_integration_api
    ) {
        return null;
    }
    return `${loopbackApiBaseUrl()}/mcp`;
}

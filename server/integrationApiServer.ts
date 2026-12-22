import express, {
    type NextFunction,
    type Request,
    type Response
} from "express";
import HttpCode from "@server/types/HttpCode";
import { jsonBodyParser } from "@server/lib/jsonBodyParser";
import { initRequestAuthStateMiddleware } from "@server/middlewares/initRequestAuthState";
import cors from "cors";
import cookieParser from "cookie-parser";
import config from "@server/lib/config";
import logger from "@server/logger";
import {
    errorHandlerMiddleware,
    notFoundMiddleware
} from "@server/middlewares";
import { authenticated, unauthenticated } from "#dynamic/routers/integration";
import { invalidateVerifySessionCacheOnWrite } from "@server/middlewares/invalidateVerifySessionCacheOnWrite";
import { logIncomingMiddleware } from "./middlewares/logIncoming";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { registry, openApiTags } from "./openApi";
import fs from "fs";
import path from "path";
import { APP_PATH } from "./lib/consts";
import * as yaml from "js-yaml";
import { z } from "zod";
import { stripIntegerBounds } from "./lib/openapi/stripIntegerBounds";
import { createMcpRouter } from "./mcp";
import { INTEGRATION_API_STANDALONE_PATH } from "./lib/integrationApiPaths";
import { createMcpOAuthMetadataRouter } from "./mcp/oauth/router";
import { MCP_STANDALONE_PATH } from "./mcp/oauth/urls";

const dev = process.env.ENVIRONMENT !== "prod";

// Generated once and shared by the dashboard mount and the standalone server
let openApiDocumentation:
    ReturnType<typeof generateOpenApiDocumentation> | undefined;

export function createIntegrationApiApp(basePath: string) {
    const app = express();
    app.use(initRequestAuthStateMiddleware);

    const trustProxy = config.getRawConfig().server.trust_proxy;
    if (trustProxy) {
        app.set("trust proxy", trustProxy);
    }

    app.use(cors());

    if (!dev) {
        app.use(helmet());
    }

    app.use(cookieParser());
    app.use(jsonBodyParser());

    if (!openApiDocumentation) {
        openApiDocumentation = generateOpenApiDocumentation();
    }
    const docs = {
        ...openApiDocumentation,
        servers: [{ url: basePath }]
    };

    if (!config.getRawConfig().flags?.disable_integration_api_docs) {
        app.use("/docs", swaggerUi.serveFiles(docs), swaggerUi.setup(docs));
    }

    // Unauthenticated OpenAPI spec endpoints
    app.get("/openapi.json", (_req, res) => {
        res.json(docs);
    });

    app.get("/openapi.yaml", (_req, res) => {
        res.type("application/yaml").send(yaml.dump(docs));
    });

    // API routes
    app.use(logIncomingMiddleware);
    // Drops the verifySession cache of the org a successful write changed
    app.use(invalidateVerifySessionCacheOnWrite);
    app.use(unauthenticated);
    if (config.getRawConfig().mcp.enabled) {
        // MCP server for AI agents at <basePath>/mcp, calling the routes below
        app.use(createMcpRouter({ integrationRouter: authenticated }));
    }
    app.use(authenticated);

    // Error handling
    app.use(notFoundMiddleware);
    app.use(explainMcpOrgPolicyRefusal);
    app.use(errorHandlerMiddleware);

    return app;
}

/**
 * An access check refused an MCP OAuth token because an org's security
 * policy (two-factor, session length, password age) doesn't let its user in:
 * say which, so the agent can tell the user, instead of "no access".
 */
function explainMcpOrgPolicyRefusal(
    err: any,
    req: Request,
    _res: Response,
    next: NextFunction
) {
    if (req.mcpOrgPolicyError && err?.status === HttpCode.FORBIDDEN) {
        err.message = `${req.mcpOrgPolicyError} Sign in to the dashboard to fix it, then connect the agent again.`;
    }
    next(err);
}

/**
 * The integration API on its own port (server.integration_port) at /v1, for
 * installs that route a separate API domain to it.
 */
export function createIntegrationApiServer() {
    const externalPort = config.getRawConfig().server.integration_port;

    const server = express();
    const trustProxy = config.getRawConfig().server.trust_proxy;
    if (trustProxy) {
        server.set("trust proxy", trustProxy);
    }
    if (config.getRawConfig().mcp.enabled) {
        // OAuth discovery for MCP clients of /v1/mcp, at this host's root
        server.use(createMcpOAuthMetadataRouter(MCP_STANDALONE_PATH));
    }
    server.use(
        INTEGRATION_API_STANDALONE_PATH,
        createIntegrationApiApp(INTEGRATION_API_STANDALONE_PATH)
    );
    server.use(notFoundMiddleware);
    server.use(errorHandlerMiddleware);

    const httpServer = server.listen(externalPort, (err?: any) => {
        if (err) throw err;
        logger.info(
            `Integration API server is running on http://localhost:${externalPort}`
        );
    });

    return httpServer;
}

function generateOpenApiDocumentation() {
    const bearerAuth = registry.registerComponent(
        "securitySchemes",
        "Bearer Auth",
        {
            type: "http",
            scheme: "bearer"
        }
    );

    registry.registerPath({
        method: "get",
        path: "/",
        description: "Health check",
        tags: [],
        request: {},
        responses: {}
    });

    registry.registerPath({
        method: "get",
        path: "/openapi.json",
        description: "Get OpenAPI specification as JSON",
        tags: [],
        request: {},
        responses: {
            "200": {
                description: "OpenAPI specification as JSON",
                content: {
                    "application/json": {
                        schema: {
                            type: "object"
                        }
                    }
                }
            }
        }
    });

    registry.registerPath({
        method: "get",
        path: "/openapi.yaml",
        description: "Get OpenAPI specification as YAML",
        tags: [],
        request: {},
        responses: {
            "200": {
                description: "OpenAPI specification as YAML",
                content: {
                    "application/yaml": {
                        schema: {
                            type: "string"
                        }
                    }
                }
            }
        }
    });

    for (const def of registry.definitions) {
        if (def.type === "route") {
            def.route.security = [
                {
                    [bearerAuth.name]: []
                }
            ];

            // Ensure every route has a generic JSON response schema so Swagger UI can render responses
            const existingResponses = def.route.responses;
            const hasExistingResponses =
                existingResponses && Object.keys(existingResponses).length > 0;

            if (!hasExistingResponses) {
                def.route.responses = {
                    "200": {
                        description: "Successful response",
                        content: {
                            "application/json": {
                                schema: z.object({
                                    data: z
                                        .record(z.string(), z.any())
                                        .nullable(),
                                    success: z.boolean(),
                                    error: z.boolean(),
                                    message: z.string(),
                                    status: z.number()
                                })
                            }
                        }
                    }
                };
            }
        }
    }

    const generator = new OpenApiGeneratorV3(registry.definitions);

    const generated = stripIntegerBounds(
        generator.generateDocument({
            openapi: "3.0.0",
            info: {
                version: "v1",
                title: "Pangolin Integration API"
            },
            servers: [{ url: "/v1" }],
            tags: openApiTags
        })
    );

    if (!process.env.DISABLE_GEN_OPENAPI) {
        // convert to yaml and save to file
        const outputPath = path.join(APP_PATH, "openapi.yaml");
        const yamlOutput = yaml.dump(generated);
        fs.writeFileSync(outputPath, yamlOutput, "utf8");
        logger.info(`OpenAPI documentation saved to ${outputPath}`);
    }

    return generated;
}

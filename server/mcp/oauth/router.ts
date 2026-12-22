import { Router, type Request, type Response } from "express";
import cors from "cors";
import { authorizationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import { clientRegistrationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/register.js";
import { revocationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/revoke.js";
import { clientsStore, mcpOAuthProvider } from "./provider";
import { SUPPORTED_SCOPES } from "./tokens";
import {
    AUTHORIZATION_SERVER_METADATA_PATH,
    PROTECTED_RESOURCE_METADATA_PATH,
    issuerUrl,
    mcpResourceUrl,
    oauthEndpointUrl
} from "./urls";

/**
 * The OAuth endpoints for MCP clients, mounted at /api/v1/oauth on the
 * dashboard API server ahead of its CORS and CSRF middleware: MCP clients
 * call them directly, not from the dashboard. The MCP SDK's handlers do the
 * protocol work (PKCE, client checks, rate limits); the provider stores
 * things.
 */
export function createMcpOAuthRouter(): Router {
    const router = Router();
    router.use(
        "/authorize",
        authorizationHandler({ provider: mcpOAuthProvider })
    );
    router.use("/token", tokenHandler({ provider: mcpOAuthProvider }));
    router.use(
        "/register",
        clientRegistrationHandler({
            clientsStore,
            // public clients only, so there are no client secrets to expire
            clientSecretExpirySeconds: 0
        })
    );
    router.use("/revoke", revocationHandler({ provider: mcpOAuthProvider }));
    return router;
}

export function authorizationServerMetadata() {
    return {
        issuer: issuerUrl(),
        authorization_endpoint: oauthEndpointUrl("authorize"),
        token_endpoint: oauthEndpointUrl("token"),
        registration_endpoint: oauthEndpointUrl("register"),
        revocation_endpoint: oauthEndpointUrl("revoke"),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        scopes_supported: SUPPORTED_SCOPES
    };
}

function protectedResourceMetadata(req: Request, mcpPath: string) {
    return {
        resource: mcpResourceUrl(req, mcpPath),
        authorization_servers: [issuerUrl()],
        scopes_supported: SUPPORTED_SCOPES,
        bearer_methods_supported: ["header"],
        resource_name: "Pangolin"
    };
}

/**
 * The discovery documents MCP clients read before signing in, served at the
 * root of the host the MCP endpoint is on: the dashboard's Next.js server for
 * the dashboard mount, the standalone integration API server for /v1/mcp.
 */
export function createMcpOAuthMetadataRouter(mcpPath: string): Router {
    const router = Router();
    const send =
        (build: (req: Request) => object) => (req: Request, res: Response) => {
            res.setHeader("Cache-Control", "public, max-age=300");
            res.json(build(req));
        };
    router.use("/.well-known", cors());
    router.get(
        AUTHORIZATION_SERVER_METADATA_PATH,
        send(() => authorizationServerMetadata())
    );
    router.get(
        `${PROTECTED_RESOURCE_METADATA_PATH}${mcpPath}`,
        send((req) => protectedResourceMetadata(req, mcpPath))
    );
    // some clients look for the resource metadata at the root
    router.get(
        PROTECTED_RESOURCE_METADATA_PATH,
        send((req) => protectedResourceMetadata(req, mcpPath))
    );
    return router;
}

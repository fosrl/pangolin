# MCP server

Pangolin serves an [MCP](https://modelcontextprotocol.io) server so AI agents
(Claude Code, Claude Desktop, Cursor...) can read and change a Pangolin
instance. It lives in `server/mcp/` and is served by the integration API at
`POST /api/v1/integration/mcp` on the dashboard domain (Streamable HTTP,
stateless), and at `POST /v1/mcp` on a separate integration API domain for
installs that set one up (`flags.enable_integration_api`).

## Connecting

Agents authenticate with an integration API key, like any API client. The
key's organizations and actions limit what the agent can do. There is no OAuth
yet.

```sh
claude mcp add --transport http pangolin https://<dashboard-host>/api/v1/integration/mcp \
  --header "Authorization: Bearer <apiKeyId>.<secret>"
```

Per-connection options, as query parameters on the URL:

| Option | Effect |
| --- | --- |
| `?readonly=true` | Only tools that read are offered and run. `call_api_operation` stays but only runs GET operations. |
| `?generic=false` | Leaves out the generic API tools for this connection. |

Server config (`config.yml`, all optional):

```yaml
mcp:
  enabled: true              # serve <integration API>/mcp
  generic_api_tools: true    # offer search/describe/call_api_operation
  docs_tools: true           # pass search_docs / read_docs_page through from the docs MCP server
  docs_mcp_url: https://docs.pangolin.net/mcp
```

## How it works

```
agent --MCP--> /api/v1/integration/mcp --(tool)--> ApiCaller --HTTP loopback--> /api/v1/integration/<route>
```

- **Tools never touch the database or call route handlers directly.** Each
  tool calls integration API routes through an `ApiCaller`
  (`server/mcp/apiCaller.ts`). The default caller sends the request to this
  server's own integration API with the agent's API key. So every tool goes
  through the same permission checks (`verifyApiKey*`, `verifyApiKeyHasAction`),
  limits, audit logging and follow-up work (Traefik reloads, device pushes) as
  an API call. Nothing about permissions is decided in the MCP layer.
- **The operation catalog** (`server/mcp/operations.ts`) is the OpenAPI
  registry filtered to the routes the integration router really serves on this
  build (OSS, enterprise or SaaS). Some routes are registered in OpenAPI but
  only served on the dashboard API; those are left out.
- **Tool inputs reuse the routes' schemas.** `catalog.field(op, name)` returns
  the zod schema of a route's body or query field, and `operationTool()`
  (`tools/factory.ts`) builds a tool whose inputs are exactly a route's path,
  query and body fields. A field added to a route reaches the tool without
  being typed twice. Tools forward the agent's raw arguments, not the parsed
  ones, because some route schemas transform values.
- **Tools appear only where they work.** A tool lists the operations it calls
  (`operations`, plus `optionalOperations` it uses when present). It is offered
  only when all of `operations` are in the catalog, so enterprise-only tools
  disappear on OSS without `#dynamic` stubs. A tool can't call an operation it
  didn't declare (`restrictApiCaller`).
- **Server instructions** (`instructions.ts`) explain Pangolin's model to the
  agent on connect. **Prompts** (`prompts.ts`) are ready-made workflows.
  **Docs tools** (`docs.ts`) pass `search_docs` and `read_docs_page` through
  from `docs.pangolin.net/mcp`, so agents look things up instead of guessing.

## Product tools vs. the generic fallback

Tools are named and described for what a user wants to do, not for one route
each. `create_http_resource` creates the resource, its targets and its access
in one call. `create_google_idp` / `create_azure_idp` / `create_okta_idp` /
`create_oidc_idp` each take only what that provider needs. Private resources
have one create tool per mode.

Everything else is reachable through `search_api_operations`,
`describe_api_operation` and `call_api_operation`. `call_api_operation` checks the
input against the route's schema before calling it.

## Adding or changing a tool

1. Put it in the matching file in `server/mcp/tools/` and add it to that file's
   exported list.
2. For a single route, use `operationTool({ op, ... })` and write a good name
   and description: what it does, when to use it, what to look up first, and a
   docs.pangolin.net link. For a workflow, use `defineTool` and take field
   schemas from `catalog.field()`.
3. Set `kind` correctly: `read`, `write`, or `destructive` (deletes, replaces a
   list, revokes, regenerates credentials). Read-only connections and client
   confirmation prompts depend on it.
4. If a value is shared with the dashboard (install commands, IdP endpoints,
   WireGuard config), import the shared helper from `src/lib/` instead of
   copying it (`installCommands.ts`, `idpProviderUrls.ts`, `wireguard.ts`).
5. Add a case to `server/mcp/tools.test.ts` for any tool that builds requests
   itself: `assertCallsValid` checks that every request it sends passes the
   route's own params, query and body schemas.

When you **add or change an integration API route**, check whether an MCP tool
should cover it. The generic tools reach it either way.

## Tests

- `server/mcp/tools.test.ts`: every tool's input builds, and the requests the
  product tools send pass the routes' validation. On enterprise and SaaS builds
  every tool must be offered, which catches renamed or unmounted routes. Run it
  under `set:oss` and `set:enterprise`.
- `server/mcp/mcp.test.ts`: the endpoint end to end over HTTP with a real API
  key against the dev database: auth, org scoping, read-only mode, the generic
  toggle and prompts.

## Later

- OAuth for the MCP endpoint, so users don't paste API keys.
- The dashboard assistant can reuse the tools with an `ApiCaller` that calls
  the dashboard API with the user's session (`createMcpRouter`'s
  `createApiCaller` option, or the tools directly).

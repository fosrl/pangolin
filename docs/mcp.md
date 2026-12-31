# MCP server

Pangolin serves an [MCP](https://modelcontextprotocol.io) server so AI agents
(Claude Code, Claude Desktop, Cursor...) can read and change a Pangolin
instance. It lives in `server/mcp/` and is served by the integration API at
`POST /api/v1/integration/mcp` on the dashboard domain (Streamable HTTP,
stateless), and at `POST /v1/mcp` on a separate integration API domain for
installs that set one up (`flags.enable_integration_api`).

## Connecting

Agents sign in one of two ways:

- **OAuth** (the default for MCP clients): add the URL with no header. The
  client gets a 401, discovers Pangolin's OAuth server, and opens the browser
  to sign in to Pangolin and approve it. The token acts as that user in every
  org where they are admin. See [OAuth](#oauth).
- **An integration API key**, like any API client. The key's organizations and
  actions limit what the agent can do. Use this for headless agents.

```sh
# OAuth
claude mcp add --transport http pangolin https://<dashboard-host>/api/v1/integration/mcp

# API key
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

## OAuth

Pangolin is its own OAuth 2.1 authorization server for the MCP endpoint
(`server/mcp/oauth/`). It is on whenever `mcp.enabled` is, in every edition.

- **Discovery.** A 401 from `/mcp` carries `WWW-Authenticate: Bearer
  resource_metadata="…"`. The protected resource metadata (RFC 9728) and the
  authorization server metadata (RFC 8414) are served at the host's root
  (`/.well-known/oauth-protected-resource/<mcp path>` and
  `/.well-known/oauth-authorization-server`): by the Next.js server on the
  dashboard domain (`server/nextServer.ts`), and by the standalone
  integration API server for `/v1/mcp`. The issuer is `app.dashboard_url`.
- **Endpoints** are the MCP SDK's handlers at `/api/v1/oauth/{register,
  authorize,token,revoke}` on the dashboard API server, mounted ahead of its
  CORS and CSRF checks. Any client may register (dynamic client
  registration). Every client is public: PKCE (S256) is required and no
  client secret is issued or stored.
- **Consent.** `/oauth/authorize` saves the request and sends the browser to
  `/auth/mcp/authorize/<requestId>`. Without a session that page sends the
  user to the normal `/auth/login` (password, passkeys, 2FA, IdPs), which
  returns them there. The page lists the orgs where the user is admin and
  offers read-only access, and server admins also get a **Server admin
  access** checkbox (off by default). Users who are admin of at least one
  org can approve; a server admin who isn't can approve only with server
  admin access ticked. The dashboard routes are `/api/v1/mcp-oauth/request/:requestId`
  (+ `/approve`, `/deny`).
- **Scopes.** `mcp` (full), `mcp:read` (read-only) and `mcp:server-admin`
  (added to either, stored as `mcpOAuthGrants.serverAdmin`; a refresh can't
  add it). See [Server admin access](#server-admin-access). A read-only grant works
  like `?readonly=true`, can't be widened by a connection or a refresh, and
  the integration API also refuses its non-GET calls. A client that asks only
  for `mcp:read` can't be given full access.
- **Tokens.** Access tokens last 1 hour, refresh tokens 30 days. Each refresh
  issues a new refresh token; replaying a used one revokes the whole grant.
  Revoking a refresh token revokes the grant, and so does **Connected
  agents** in the user's profile menu (`GET /user/:userId/mcp-grants`,
  `DELETE /user/:userId/mcp-grant/:grantId`, `server/mcp/oauth/userGrants.ts`).
  Codes and tokens are random
  with a prefix (`pmcp_at_`, `pmcp_rt_`, `pmcp_ac_`) and stored as SHA-256
  hashes, so `rotateServerSecret` has nothing to re-encrypt. Expired rows are
  cleaned up hourly. Tables: `mcpOAuthClients`,
  `mcpOAuthAuthorizationRequests`, `mcpOAuthGrants`, `mcpOAuthCodes`,
  `mcpOAuthTokens`.
- **Org security policies.** `getApiKeyOrgRows` also runs the dashboard's
  `checkOrgAccessPolicy` (`server/mcp/oauth/orgPolicy.ts`): required 2FA,
  password expiry and max session length. A grant's session length counts
  from `mcpOAuthGrants.signedInAt`, the approving session's `issuedAt`; the
  dashboard assistant is checked against the user's own session. A refusal's
  403 says which policy failed (`req.mcpOrgPolicyError`).
- **Not for MCP.** Routes that would let an agent step outside its user's
  access refuse every MCP client with `verifyApiKeyNotMcp`, and `NOT_FOR_MCP`
  (`server/mcp/operations.ts`) keeps them out of the generic tools. Today:
  `POST /user/:userId/session`, even for server admins.
- **MCP only.** The MCP server calls the integration API over loopback with
  the agent's token plus `x-pangolin-mcp-loopback`, a random secret that
  lives only in this process. `verifyApiKey` refuses an MCP token without it,
  so the token isn't a general API credential.
- **Permissions.** `verifyApiKey` signs the token in as a stand-in
  `req.apiKey` (`mcp-oauth:<grantId>`, not root) plus `req.mcpOAuth`. Every
  integration access check gets the key's org link from
  `getApiKeyOrgRows()` (`server/lib/apiKeyOrgAccess.ts`), which for an OAuth
  token returns a link only when the user is admin of that org **right now**.
  `verifyApiKeyHasAction` checks the action the way the dashboard checks the
  user (`userHasOrgAction`: their roles' `roleActions` and their own
  `userActions` in the org the route's access middleware resolved), so it
  must come after that middleware. Server-level routes have no org: there it
  passes only after `verifyApiKeyIsRoot` (server admins) or
  `verifyApiKeyCanCreateOrg` let the request through
  (`req.apiKeyServerLevel`). `verifyApiKeyIsRoot` refuses non-server-admins. Losing admin in every org makes the MCP
  endpoint answer 401 so the client signs in again. Audit logs record the
  user as the actor.

### Server admin access

A server admin can allow server admin access on the consent page. The token
then passes `verifyApiKeyIsRoot`, so the root-only routes work: global IdPs
and their org policies, every user and organization (`GET /orgs`, deleting
an org), sharing domains and IdPs. It is **not** a root key: `req.apiKey.isRoot`
stays false, so every organization check still goes through
`getApiKeyOrgRows()` and needs org admin. Root-only routes that change what's
inside one org check org admin themselves for OAuth (`importOrgDomain`,
`importOrgIdp` for both orgs, `unassociateOrgIdp`).

- `authenticateMcpAccessToken` sets `req.mcpOAuth.serverAdmin` only when the
  grant has it **and** `users.serverAdmin` is still true, on every request.
- A server admin with no admin orgs can connect only with it; the MCP
  endpoint answers 401 once they have neither.
- Tools get `ctx.key.serverAdmin`; use `hasServerAccess(ctx.key)` (root key
  or server admin) for server-level paths. `list_orgs` then lists every org,
  marked `manageable` when the user is admin of it.
- The dashboard assistant's tokens include it (still checked live).

**Creating organizations is a user action, not a root one.** In the
dashboard any user can create an org unless `flags.disable_user_create_org`
limits it to server admins. `PUT /org` and `GET /pick-org-defaults` use
`verifyApiKeyCanCreateOrg` (root key or any signed-in MCP user), and
`createOrg` acts as the MCP user (`req.mcpOAuth`) like a session: the flag,
Cloud plan limits and billing apply, and they become the owner. Only a root
key falls back to making the server admin the owner. Tool: `create_org`.

When you add an integration access middleware, get the key's org link from
`getApiKeyOrgRows()`; don't query `apiKeyOrg` directly, or OAuth tokens
won't reach the route.

## Pangolin CLI

`pangolin api` in the CLI is the command-line counterpart of the generic
tools: `pangolin api endpoints` and `describe` read
`<dashboard>/api/v1/integration/openapi.json`, and `pangolin api <path>`
calls the integration API there. It calls as the logged-in user, on the same
terms as an MCP OAuth grant (`server/mcp/oauth/cliSessions.ts`):

- It sends its login session as `Authorization: Bearer pcli_<session token>`.
  `verifyApiKey` validates the session and signs the request in like an MCP
  token (`req.mcpOAuth`, stand-in `req.apiKey` `mcp-oauth:pangolin-cli:<userId>`),
  so org access needs org admin, org policies are checked against that
  session, and `verifyApiKeyNotMcp` routes stay closed. Server admins get
  server admin access, checked live, as in the dashboard assistant.
- No loopback header is needed: the session already works on the whole
  dashboard API. The integration API never reads the session cookie, only
  the header.
- Signing out or the session expiring ends access. There's no grant to
  revoke, and it doesn't show under Connected agents.
- `x-pangolin-read-only: true` (`pangolin api --read-only`) limits a request
  to GET, like `?readonly=true` on an MCP connection.
- An API key works too (`PANGOLIN_API_KEY`), for agents with no login.

The OpenAPI document lists only the operations the integration routers serve
on this build (`servedOperations` in `server/mcp/operations.ts`, also used by
the MCP catalog), so the docs, the CLI and MCP agree.

## Product tools vs. the generic fallback

Tools are named and described for what a user wants to do, not for one route
each. `create_http_resource` creates the resource, its targets and its access
in one call. `create_google_idp` / `create_azure_idp` / `create_okta_idp` /
`create_jumpcloud_idp` / `create_oidc_idp` each take only what that provider
needs. Private resources have one create tool per mode.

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

When you **add a feature or option** (a new IdP type, resource mode, site type,
log type or setting), update the MCP text that lists its siblings in the same
change. Tool inputs that come from route schemas follow on their own, but
these are written by hand and go stale:

- tool `description`s that list the options ("Google, Azure, Okta or any
  OIDC provider");
- `.describe()` text, enums and lists in `defineTool` inputs;
- `DOCS` links;
- `server/mcp/instructions.ts` (the routing hints at the top).

For a new IdP type, for example: add or extend the tool in
`server/mcp/tools/identityProviders.ts`, name the type in the IdP tool
descriptions and `instructions.ts`, and add its docs link. To find every
place, search `server/mcp/` for the existing siblings' names (`azure`, `okta`).
Removing or renaming an option means removing it from that text too.

Paid fields: tool inputs take their field schemas from the routes, so a field
wrapped in `paidField(...)` in its route (`docs/crud-endpoints.md` § 6b) is
already marked "Paid feature" in the tool. Don't add the note in a tool's
description; mark the route's field instead. A `defineTool` field you type
yourself instead of taking from `catalog.field()` loses the mark.

## Dashboard assistant

"Ask Pangolin AI" in the dashboard sidebar uses these same tools. On every
edition, it's for org admins only, the same rule as MCP OAuth. It's off
unless the `ai_agent` section is set in `config.yml`, on every edition
and on Pangolin Cloud.

```yaml
ai_agent:
    provider: anthropic # anthropic | openai | google | openai-compatible
    model: claude-sonnet-5-5
    api_key: ... # or AI_AGENT_API_KEY
    base_url: https://gateway.example.com/v1 # optional for any provider; required for openai-compatible
    read_only: false # true: the assistant can only look, for every user
    approvals: user_choice # always | user_choice (default) | never
    suggestions: true # false hides the suggested questions in an empty chat
    # website_mcp_url: https://pangolin.net/mcp # Pangolin Cloud only
    docs_tools: true # search docs.pangolin.net
    max_steps: 20
    rate_limit_per_minute: 10
    # enabled: false turns it off while keeping the section
```

How a chat request works (`server/routers/aiAssistant/chat.ts`):

1. The route checks that the user is admin of some org, then issues a token
   for them that lasts the request (`oauth/assistantTokens.ts`, in memory
   only).
2. It connects to this server's own MCP endpoint over loopback with that
   token and the loopback header (`lib/aiAssistant/pangolinTools.ts`). The
   endpoint treats it like an OAuth grant with full access: the user, in the
   orgs they administer. The token is refused without the loopback header, so
   it can't be used from outside, and it's revoked when the request ends.
3. The model gets the Pangolin tools, the docs tools and, on Cloud, the
   website tools (`#dynamic/lib/aiAssistant/extras`). It also gets this
   server's MCP instructions. Every call goes through the integration API
   like any MCP client's, and audit logs show the user.
4. Tools that change something (`kind` other than `read`) can stop for an
   Approve/Deny card in the panel, depending on `approvals`:
   - `always`: every change waits for approval.
   - `user_choice` (default): the same, but the card has an "Always allow
     changes" checkbox. The choice is kept per user in the browser
     (localStorage), sent as `autoApprove` with each request, and shown as a
     chip by the chat input that turns it off. The server ignores
     `autoApprove` in the other modes (`lib/aiAssistant/approvals.ts`).
   - `never`: changes run without asking.

   Approval requests are HMAC-signed with a key derived from the server
   secret, so the browser can't approve a call the model didn't make. When
   approvals are on, the prompt makes the card the only confirmation (no
   "are you sure?" in the chat first); when they're off, it confirms
   destructive changes in the chat.

The assistant can also open dashboard pages with `open_dashboard_page`. That
tool has no server side: the panel runs it in the browser, only for pages of
orgs the user administers (and `/admin` for server admins). The path is
checked after resolving `..` and encoded dots, and it must stay on this
dashboard. The panel then reports back what it opened, and its activity line
offers "Go back". The prompt allows navigation only when the user asks. It never
navigates on its own after a change: instead, each change in the chat has an
"Open" button for the page its result links to (`dashboardPathOf`). The panel
tells changes from reads by the tool name's verb; `tools.test.ts` checks that
read tools, and only they, start with a read verb (`isReadToolName`). Paths and the main page list are in
`src/lib/aiAssistantNavigation.ts`; a test checks every listed page exists in
`src/app`, so add new main sections there.

The browser keeps each user's chats in localStorage
(`src/lib/aiAssistantHistory.ts`: up to 30, oldest dropped first, and older
ones make room when storage is full); the history button in the panel lists
them to reopen or delete, and "New chat" starts another. Nothing about past
chats is stored on the server. For the open chat it sends the whole
conversation, tool calls and approvals included. After an answer that changed
something, it refreshes the dashboard's data. If MCP is off
(`mcp.enabled: false`), the assistant still answers from the docs but can't
see or change anything.

Cloud-only parts stay in `server/private/lib/aiAssistant/`: the website MCP,
the email support pointer, analytics and votes. Analytics records only the
names of dashboard tools, not their inputs.

## Tests

- `server/lib/aiAssistant/assistant.test.ts`: the assistant's token through
  the MCP endpoint (acts as the admin; refused without the loopback header,
  after revoking, and for non-admins), which tools need approval, the prompt.
- `src/lib/aiAssistantNavigation.test.ts`: the page list matches `src/app`;
  only dashboard paths of the user's admin orgs can be opened.

- `server/mcp/tools.test.ts`: every tool's input builds, and the requests the
  product tools send pass the routes' validation. On enterprise and SaaS builds
  every tool must be offered, which catches renamed or unmounted routes. Run it
  under `set:oss` and `set:enterprise`.
- `server/mcp/mcp.test.ts`: the endpoint end to end over HTTP with a real API
  key against the dev database: auth, org scoping, read-only mode, the generic
  toggle and prompts.
- `server/mcp/oauth/oauth.test.ts`: the OAuth flow over HTTP: registration,
  consent, PKCE, refresh rotation and reuse, revocation, scopes.
- `server/mcp/mcpOAuth.test.ts`: the MCP endpoint with an OAuth token: org
  scoping by admin role, read-only grants, the loopback-only rule, losing
  admin.

## Later

- A "connected apps" page to list and revoke MCP OAuth grants (revocation
  works through the OAuth revoke endpoint today).
- The dashboard assistant can reuse the tools with an `ApiCaller` that calls
  the dashboard API with the user's session (`createMcpRouter`'s
  `createApiCaller` option, or the tools directly).

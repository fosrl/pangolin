# Pangolin — agent guide

Pangolin is an identity-aware reverse proxy / VPN with a dashboard. The repo holds
an Express API server (`server/`) and a Next.js dashboard (`src/`) that share
types via path aliases. Read this file first. It holds the hard rules and points
to the detailed docs so you don't have to search for where things live.

## Detailed docs (read the one that matches your task)

| Topic | File |
| --- | --- |
| Where everything lives (directory map) | `docs/repo-map.md` |
| Public vs private resources, tables, routes, blueprint sync | `docs/resources.md` |
| Enterprise code: `server/private`, `#private`, `#dynamic`, stubs, private config | `docs/enterprise-private-code.md` |
| DB schema (SQLite + Postgres parity), migrations, encrypting secrets | `docs/database.md` |
| Storing a new encrypted value: add it to `rotate-server-secret` | `docs/server-secret-rotation.md` |
| Dashboard UI conventions (Credenza, banners, tabs, pages vs modals, i18n) | `docs/ui-conventions.md` |
| Building a CRUD endpoint | `docs/crud-endpoints.md` |
| Changing memberships, roles, user profiles or clients: which rebuilds and pushes to call, user usage | `docs/client-device-sync.md` |
| Direct connections between clients and sites: local endpoints, IPv6, hole punching, router port mapping, relay to direct (spans olm, newt and gerbil) | `docs/direct-connections.md` |
| TCP 443 between sites or clients and exit nodes when the network blocks UDP (spans olm, newt and gerbil) | `docs/tcp-relay.md` |
| Two-factor methods, asking for a second factor in a route, passkeys on org login domains | `docs/mfa.md` |
| IdP vs admin-managed roles (role management, `autoManaged`, `allowManualRoles`, `manuallyAssigned`), one role per user without `fullRbac` in IdP login and directory sync | `docs/role-management.md` |
| Writing and running tests, tests that touch the DB | `docs/testing.md` |
| Changing what goes onto an exit node's Traefik config, signalling nodes to reload | `docs/traefik-config-sync.md` |
| Translating `messages/*.json` (scripts, runbook) | `docs/translations.md` |
| MCP server for AI agents (`server/mcp/`): tools, adding one, tests | `docs/mcp.md` |

## Hard rules

### Naming
- **Public resource = proxy resource = `resource`**, stored in the **`resources`** table, code in `server/routers/resource/`.
- **Private resource = site resource = client resource = `siteResource`**, stored in the **`siteResources`** table, code in `server/routers/siteResource/`.
- "Every resource" means both kinds: a change to resources usually needs the same change on site resources.

### Resources and blueprints
- When you change `createResource` / `updateResource` or `createSiteResource` / `updateSiteResource` (new field, renamed field, new mode), also update the **blueprint** schema and apply/export logic so the same thing can be done from a blueprint. See the checklist in `docs/resources.md`.
- Every resource route on the **integration API** (`server/routers/integration.ts`, `server/private/routers/integration.ts`) needs a `public-resource` alias next to the legacy `resource` path. Site resource routes need a `private-resource` alias next to `site-resource`. Register both paths in OpenAPI.

### Database
- The app runs on **SQLite or Postgres**. Every table change goes in **both** `server/db/pg/schema/*.ts` and `server/db/sqlite/schema/*.ts`, and the two must match.
- Use only portable column types. No Postgres-only features: no `timestamp`/`date` columns, no `json`/`jsonb`, no enums, no arrays. Store times as epoch numbers (`bigint({mode:"number"})` in pg, `integer` in sqlite) or ISO strings (`varchar`/`text`). Store JSON as `text`.
- **Never write migrations** (`server/setup/scripts*/`, `migrations*.ts`, SQL). They're generated for each release with drizzle. Instead, write migration notes in `server/setup/migrationNotes/<next-untagged-version>.md`, or update that file if it already exists. The notes cover what drizzle can't do: copying values, generating values for existing rows, renames, backfills, encryption, config changes. See `docs/database.md` § Migration notes.
- **Encrypt sensitive values** (secrets, API keys, client secrets, passwords that must be recovered) with `encrypt`/`decrypt` from `@server/lib/crypto`, keyed with `config.getRawConfig().server.secret!`. Values that only need verifying get hashed instead.
- **Every new encrypted column must be re-encrypted by `cli/commands/rotateServerSecret.ts`.** Add it in the same change, or a secret rotation leaves it unreadable. See `docs/server-secret-rotation.md`.

### Enterprise / private code
- Everything in `server/private/` ships only in the enterprise and SaaS builds. Every file there needs the Fossorial Commercial License header (see `scripts/license_header_checker.py`).
- Inside `server/private/`, import other private files with `#private/...`. Never use `#dynamic` there.
- Outside `server/private/`, **never** import `#private`. Use `#dynamic/...`. It resolves to `server/private/<path>` on enterprise/SaaS builds and `server/<path>` on OSS builds. So you need **both files**: the real one in `server/private/...` and an OSS stub (or reduced version) at the same relative path in `server/...` with the same exports.
- Private config values go in `server/private/lib/readConfigFile.ts` (`privateConfigSchema`) and are read through `privateConfig` from `#private/lib/config`. They don't go in the public `server/lib/readConfigFile.ts`. Private DB tables go in `server/db/{pg,sqlite}/schema/privateSchema.ts`.

### UI
- **Translate every user-facing string** with `t("key")` (`useTranslations()` in client components, `await getTranslations()` from `next-intl/server` in server components). Don't hard-code strings in the UI, including toasts, labels, placeholders, descriptions and tab titles.
- **Add new keys only to `messages/en-US.json`.** Never edit the other `messages/*.json` files while doing feature work. They're filled in by a separate translation run with `scripts/translations.mjs` (see `docs/translations.md` and the `translations` skill).
- Use **Credenza** (`@app/components/Credenza`) for every modal or dialog. Don't use `Dialog`, `Sheet`, `Drawer` or `AlertDialog` directly.
- For informational or help content on a page, use a **`DismissableBanner`** (`@app/components/DismissableBanner`), not an `Alert`.
- If an object has more than a handful of settings, give it **pages** (a list page, a create page, and `[id]/<tab>` pages with a `layout.tsx` + `HorizontalTabs`) rather than a modal. Keep Credenzas for small, quick forms and confirmations.
- Forms use `react-hook-form` with `zodResolver` and a zod schema.
- Submit buttons use the `loading` prop. Don't change the button text while loading.
- Prefer `type` over `interface` in TypeScript.

### Tests
- Use `node:test` and `node:assert/strict` in a `<name>.test.ts` next to the code. No other test framework, no custom assert helpers, no `console.log` progress or `process.exit` in tests.
- Test the real code. Never paste a copy of the function under test into the test file. If it can't be imported because of an import cycle, move it into a small module with few imports.
- Tests use the existing dev database and **never create, migrate or delete a database** (no temp dirs with their own `config/`, no child processes running `migrate.ts`). Insert your own rows with `testId()` / `createTestOrg()` from `@test/db`, scope assertions to those rows, and delete them in `after()`. See `docs/testing.md`.

### Traefik config sync
- `server/lib/traefik/configUpdates.ts` decides which exit nodes reload after a change, and copies how `getTraefikConfig` (`server/lib/traefik/` and `server/private/lib/traefik/`) picks what goes onto each node. If you change node selection in `getTraefikConfig`, update `configUpdates.ts` to match.
- A route or job that writes data `getTraefikConfig` reads must call `notifyTraefikConfigChanged` after commit. See `docs/traefik-config-sync.md`.

### Devices and memberships
- A change to org membership, roles, a user's name, email or username, or clients must also update the devices: call the follow-up helpers listed in `docs/client-device-sync.md`, after commit. IdP login, directory sync and rekey must make the same calls as the CRUD routes.
- Add and remove members only through `assignUserToOrg` / `removeUserFromOrg`. Delete users only through `server/lib/userDeletion.ts`, never by deleting the row alone.
- Change a user's roles only through `planAdminRoleEdit` / `planSyncedRoles` + `applyRoleRowChanges`, never by deleting and re-inserting `userOrgRoles` rows: each row records whether an admin or the IdP added it. See `docs/role-management.md`.

### MCP server
- MCP tools (`server/mcp/`) call integration API routes through an `ApiCaller`, never the database or route handlers, so permissions, limits and audit logging stay in one place. Take tool input fields from the routes' schemas (`catalog.field`, `operationTool`) rather than retyping them.
- When you add or change an integration API route, check whether an MCP tool should cover it or needs updating. See `docs/mcp.md`.
- **Keep the MCP tools in step with the product.** When a feature adds an option, a type or a mode, update the tools and their hand-written text in the same change: tool descriptions, field `.describe()` text, enums and lists typed in `defineTool` inputs, docs links (`DOCS`), and `server/mcp/instructions.ts`. Field schemas taken from routes update themselves; anything written by hand doesn't. Examples:
  - A new identity provider type: add a tool or extend the IdP tools in `server/mcp/tools/identityProviders.ts`, list it in their descriptions, and add its docs link.
  - A new resource mode, site type, log type or setting: mention it wherever a tool description lists the existing ones.
  - A new main dashboard section (a top-level settings page): add it to `DASHBOARD_PAGES` in `src/lib/aiAssistantNavigation.ts` so the AI assistant can open it.
  - A renamed or removed option: remove it from every description that names it, so agents aren't sent after something that's gone.
- Name MCP tools `<verb>_<thing>`. Read tools use a read verb (`get`, `list`, `query`, `search`, `describe`, `export`, `lookup`, `test`), and tools that change things never do: the dashboard assistant relies on it, and `server/mcp/tools.test.ts` checks it.
- Before you finish, search `server/mcp/` for the names of the feature's siblings (e.g. `azure`, `okta` for a new IdP) to find every list that should now include it.

### Paid features
- Every body field that needs a paid feature (Enterprise Edition or a paid Cloud plan) must be wrapped in `paidField(...)` in the route's zod schema, the one passed to `registry.registerPath`. That wrapper is what puts the "Paid feature (...)" note in the field's description, so it shows in the API docs (`/api/v1/docs`) and in MCP tool inputs. A field gated only in the handler, or only described by hand, has no note. Then call `enforcePaidFields` in the handler (`docs/crud-endpoints.md` § 6b).
- This applies when you add a paid field, when you gate an existing field, and when you add a route (or blueprint field) that takes a field some other route already marks paid. Never strip paid fields silently or keep them in a separate list.
- In the dashboard, a paid feature needs both gates. When `env.flags.disableEnterpriseFeatures` is on (`disable_enterprise_features` in the config), hide its UI: tabs, sidebar entries, table columns, filters, cards and links. Otherwise, for orgs without the license or plan, show `<PaidFeaturesAlert tiers={tierMatrix.x} />` and disable the controls with `usePaidStatus().isPaidUser(...)`. The flag only affects the dashboard, not the API. See `docs/ui-conventions.md`.

### API verb convention
`PUT` = create, `POST` = update. Don't "fix" this.

## Commands

- `npm run dev` runs the API server (tsx watch). The Next app is served by the same process.
- `npx tsc --noEmit` type-checks. The active build and DB driver come from `tsconfig.json` and `server/build.ts` / `server/db/index.ts`, which are gitignored and **generated** by `npm run set:{oss,enterprise,saas}` and `npm run set:{sqlite,pg}`. Switch builds with those scripts instead of editing the files by hand. Type-check under both `set:oss` and `set:enterprise` when you touch `#dynamic` code.
- `npm run format` / `npm run format:check` run Prettier (4-space indent).
- `npm run translations:status` / `translations:extract` / `translations:apply` / `translations:validate` drive a translation run (`docs/translations.md`). `npm run translations:check` checks en-US.json against the code.
- `npm test` runs the tests (needs `npm run dev:setup` done first). `npm run test:file -- <path>` runs one file. `npm run test:integration` runs the `*.itest.ts` tests that need Redis (see `docs/testing.md`).

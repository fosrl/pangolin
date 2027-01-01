# Traefik config sync

How exit nodes learn that their Traefik config changed, and what you must
update when you change what goes onto a node. Read this before touching
`getTraefikConfig` (either copy), `server/lib/traefik/configUpdates.ts`, or any
route or background job that writes data `getTraefikConfig` reads.

## How a node gets its config

Each exit node runs `TraefikConfigManager` (`server/lib/traefik/TraefikConfigManager.ts`).
It pulls its config from `getTraefikConfig` in two ways:

- **Poll:** every `traefik.monitor_interval` (default 10 s).
- **Signal:** right after a change, so a new resource works in the browser
  straight away. A signal goes to one exit node's channel or to `"all"`. The
  manager waits 500 ms (to collapse bursts and let the write reach read
  replicas) and then runs one cycle. A signal also makes that cycle read the
  not yet routed (parked) cert domains fresh instead of from their 60 s cache.

Transport, picked with `#dynamic/lib/traefik/configUpdateTransport`:

| Build | Transport |
| --- | --- |
| OSS (`server/lib/traefik/configUpdateTransport.ts`) | in-process; the API and the manager share a process |
| Enterprise/SaaS (`server/private/lib/traefik/configUpdateTransport.ts`) | Redis pub/sub on `traefik:config-update:<exitNodeId>` and `traefik:config-update:all`, in-process when Redis is off |

Remote exit nodes get their config through the hybrid API and only poll.

## Reads that only send changes

A node rebuilds its config every few seconds, and a pop outside the
database's network pays for every byte of it. On Postgres the big reads ask
the database for a fingerprint and get the data only when it changed:

- Target rows (`server/lib/traefik/targetRows.ts`): the node keeps them and
  reads only the targets whose row hash differs. Only for the process's own
  exit node; remote exit nodes asking through the hybrid API get a plain read.
- Redirects and parked domains: `readRowsIfChanged`
  (`server/lib/changedRead.ts`).

The database is still asked on every rebuild, so a change is never seen later
than with a plain read. Keep new columns in `targetRowColumns`, so they are
part of the hash, and don't join a table that can have several rows per target
unless you need its columns: every extra row is sent and hashed. SQLite always
runs the plain query.

## The rule

`server/lib/traefik/configUpdates.ts` decides **which nodes** get a signal. Its
resolvers copy how `getTraefikConfig` decides **what goes onto each node**. The
two have to agree. If they drift apart, the poll still fixes things, but users
get up to one poll interval of 404s or TLS errors the first time they open a
resource.

So:

1. **Changing node selection in `getTraefikConfig`** (`server/lib/traefik/getTraefikConfig.ts`
   or `server/private/lib/traefik/getTraefikConfig.ts`): update the matching
   resolver in `configUpdates.ts`, the table below and
   `server/lib/traefik/configUpdates.test.ts`. Node selection is anything that
   decides whether a router, service or certificate goes onto a given exit
   node: the site/exit node filters, `siteTypes`, which kinds are emitted on
   every node, and the parked-cert rule.
2. **Writing data `getTraefikConfig` reads** (new route, new field that
   changes routing, background job): call `notifyTraefikConfigChanged(scope,
   reason)` **after the transaction commits**, never inside it. Get the scope
   from a resolver in `configUpdates.ts`, or add one there. Don't compute
   exit node ids inline in the route.
3. **Deletes:** resolve the scope **before** deleting, since afterwards the
   rows that decide the nodes are gone (see `deleteResource.ts`,
   `deleteSiteResource.ts`).
4. **Moves:** when a change can move something between nodes, signal both
   sides: merge the scope from before the change with the scope after it
   (see `updateSiteResource.ts`, `updateTarget.ts`, the site move in
   `handleNewtRegisterMessage.ts`).
5. When unsure, `"all"` is always correct. It just costs every node one extra
   cycle.

`notifyTraefikConfigChanged` is fire-and-forget. It never throws or delays the
response, and the resolvers fall back to `"all"` if their lookup fails.

## What goes where

| `getTraefikConfig` puts it on | Resolver in `configUpdates.ts` |
| --- | --- |
| Resources (and browser gateway resources): the exit nodes of the sites their enabled targets are on | `getExitNodeScopeForResources`, `getExitNodeScopeForSites` |
| Local sites with no exit node: every node with `local` in `siteTypes` | `scopeFromSiteRows` returns `"all"` |
| Inference resources and inference site resources: every node except remote exit nodes (the hybrid API passes no AI gateway URL, and the DNS server never answers with one for them) | `"all"` in `getExitNodeScopeForResources` / `getExitNodeScopeForSiteResources` |
| Redirects, and resources with a redirect attached: every node | `"all"` in the redirect routes and `getExitNodeScopeForResources` |
| HTTP site resource alias cert placeholders: the exit nodes of the sites in their network | `getExitNodeScopeForSiteResources` |
| Login pages: the exit node stored on the login page | `exitNodeScopeOf(loginPage.exitNodeId)` |
| Parked certs (pangolin cert mode): every node loads the cert of an HTTPS resource no node routes yet | `parkedResourceCondition` in `getExitNodeScopeForResources` returns `"all"` |

The parked rule lives in `server/lib/traefik/parkedResources.ts` and is shared
by `getExitNodeScopeForResources` and `queryParkedCertDomains`
(`server/private/lib/traefik/parkedCertDomains.ts`), so changing it changes
both.

## Who sends signals today

- Resources: `createResource`, `updateResource`, `deleteResource`
- Targets: `createTarget`, `updateTarget`, `deleteTarget`
- Site resources: `createSiteResource`, `updateSiteResource`, `deleteSiteResource`
- Redirects: `createRedirect`, `updateRedirect`, `deleteRedirect`
- Login pages: `createLoginPage`, `updateLoginPage`, `deleteLoginPage`
- Blueprints: `applyBlueprint`
- Losing provided domains (trial end, plan cancelled):
  `disableProvidedDomainResources` (`server/private/lib/billing/providedDomainResources.ts`)
- Sites: `handleNewtRegisterMessage` when a site moves to another exit node
- Certificates: `/cert/sync` (`syncCertificate.ts`, called by pops) and
  Pangolin's own `certificate-service.ts`, for new certificates only. Renewals
  don't signal, because the old cert is still valid and the nodes' renewal
  check picks up the new one.

Known gap: a site's exit node being cleared without a newt register (for
example when an exit node row is deleted) doesn't signal, so it waits for the
poll and the parked cache.

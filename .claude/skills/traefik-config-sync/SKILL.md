---
name: traefik-config-sync
description: Use whenever a task changes what goes onto an exit node's Traefik config or the data it is built from. That includes editing `getTraefikConfig` (`server/lib/traefik/getTraefikConfig.ts` or `server/private/lib/traefik/getTraefikConfig.ts`), `server/lib/traefik/configUpdates.ts`, `TraefikConfigManager`, parked certs (`parkedResources.ts`, `parkedCertDomains.ts`), or adding a route or background job that writes resources, targets, sites' exit nodes, site resources, redirects, login pages or certificates.
---

Read `docs/traefik-config-sync.md` before changing code.

`server/lib/traefik/configUpdates.ts` decides which exit nodes get told to
reload. It copies how `getTraefikConfig` decides what goes onto each node, so
the two must agree. Check each of these:

1. **Node selection changed in `getTraefikConfig`** (either copy): update the
   matching resolver in `configUpdates.ts`, the "What goes where" table in the
   doc, and `server/lib/traefik/configUpdates.test.ts`.
2. **New write to data `getTraefikConfig` reads:** call
   `notifyTraefikConfigChanged(scope, reason)` after the transaction commits,
   never inside it. Take the scope from a resolver in `configUpdates.ts`, or
   add one there.
3. **Deletes:** resolve the scope before deleting.
4. **Moves:** merge the before and after scopes with `mergeExitNodeScopes`.
5. **Parked rule changed:** it lives in `parkedResourceCondition`
   (`server/lib/traefik/parkedResources.ts`) and feeds both the parked cert
   query and the resolver.
6. Not sure which nodes? Use `"all"`.

Say in your summary which of these applied and what you did for each.

# AI Guardrail API

CRUD for AI guardrails (`server/routers/aiGuardrail/`). Table `aiGuardrails`
in `server/db/{pg,sqlite}/schema/schema.ts`, type `AiGuardrail`. Built the same
way as the budgets in `server/routers/aiBudget/` (see its README), with one
difference: a scope holds at most one guardrail row.

## What a guardrail is

A row holds the checks run on AI requests:

- `secretsEnabled` / `secretsAction` (`block` | `redact` | `detect`): secrets
  detection.
- `piiDetectors`: JSON array of PII detectors, one per type, each with an
  action (and a pattern for custom types).
- `regexRules`: JSON array of custom regex rules, at most `MAX_AI_REGEX_RULES`.
- `enabled`.

The zod schemas and parsers for the JSON columns are in
`server/lib/aiGovernance/guardrails.ts`, which has no DB imports so the
blueprint code and the device policy can share it. Routes return
`AiGuardrailView` (`toAiGuardrailView`), with the JSON columns parsed.

Every guardrail belongs to an org and to at most one of `providerId`,
`modelId`, `resourceId`, `siteResourceId`, `roleId` or `virtualApiKeyId`.
With none set it's org-wide. Setting more than one is rejected (`400`,
`GUARDRAIL_SCOPE_ERROR` in `scope.ts`).

## Where guardrails apply

**On devices**, only the role scope. `resolveRegulatedApps` loads the
enabled guardrails of every role a device's user has, merges them
(`mergeGuardrails` in `server/private/lib/aiGovernance/regulate.ts`: strictest
secrets action, PII and regex rules combined) and applies the result to every
app those roles guard or route through the gateway. Creating, updating or
deleting a role guardrail pushes the policy to that role's devices.

**In the AI gateway**, every scope, org-wide included. See below.

## In the AI gateway

`handleAiGatewayProxy` calls `applyGatewayGuardrails`
(`#dynamic/lib/aiGovernance/gatewayGuardrails`, a no-op in OSS) once the
request is authorized, has a provider and is within budget. The code is in
`server/private/lib/aiGovernance/`:

- `applicableGuardrails.ts` finds the rows that apply: org-wide, provider,
  every model whose key matches, resource or site resource, virtual API key,
  and the roles of the user or machine client.
- `gatewayGuardrails.ts` checks the license, merges the rows with
  `mergeGuardrails` and caches the result for 8 seconds, so that's how long an
  edit can take to apply. If the lookup fails, the request fails.
- `inspectRequest.ts` walks the parsed body and redacts it in place, before
  translation, so the provider and the session log only get the redacted text.
- `inspect.ts` runs the rules on a string and `secrets.ts` the gitleaks rules.
  Both are ports of `olm/aigov`. Change them together, so a guardrail does the
  same thing on a device and in the gateway.

A match with the block action returns `400` in the client's own error format
(type `guardrail_intervention`) naming the rules, and nothing is sent. Matches
are written to the AI governance log with rule names only, no app, and the
resource and the user, virtual API key or machine client behind the request. Requests with no match aren't logged there.

Not checked: the top-level system prompt and tool definitions (`system`,
`instructions`, `systemInstruction`, `tools`, ...) and `<system-reminder>`
blocks, because coding agents put session context there; protocol ids; base64
file data; signed reasoning blocks; and the model's responses. System messages
inside `messages` or `input` are checked.

Patterns run on RE2 (`re2js`), and saving one RE2 can't compile is refused.
Scanning costs about 40 ms per MB and rule. It gives up the event loop every
10 ms between rules and strings, and long strings with no match are remembered
so that resent conversation history isn't scanned again.

The secret rules are generated. To update them, run
`scripts/generate-secret-rules.py` here and `aigov/gen_secret_rules.py` in olm
with the same gitleaks version.

## Uniqueness

One row per scope: unique constraints `ai_guardrail_{provider,model,resource,
site_resource,role,virtual_api_key}_uniq` on each scope column. NULL never
collides under a unique index, so `guardrailScopeTaken` also checks the
org-wide case (`orgId = X` and every scope column null) in code. A second row
for a scope returns `409` ("Guardrails already exist for this scope"). Update
checks the merged next scope, like `updateAiBudget`.

## Licensing

Guardrails need `TierFeature.AiGovernance`, and secrets detection also needs
`TierFeature.AiSecretsDetection`. The create and update routes mark the fields
with `paidField` (`guardrailFields.ts`) and call `enforcePaidFields`, so an
unlicensed org gets a `403` naming the fields, but can still turn checks off,
disable a guardrail or delete it. Blueprints use `checkAiGuardrailSettings`
from `#dynamic/lib/aiGovernance/regulation` (the OSS stub always refuses).

## Routes

Registered in `server/routers/external.ts` and `server/routers/integration.ts`
after the AI budget routes. `PUT` = create, `POST` = update.

| Method | Path | Middleware | Action |
|---|---|---|---|
| PUT | `/org/:orgId/ai-guardrail` | `verifyOrgAccess` | `createAiGuardrail` |
| GET | `/org/:orgId/ai-guardrails` | `verifyOrgAccess` | `listAiGuardrails` (paginated) |
| GET | `/ai-guardrail/:guardrailId` | `verifyAiGuardrailAccess` | `getAiGuardrail` |
| POST | `/ai-guardrail/:guardrailId` | `verifyAiGuardrailAccess` | `updateAiGuardrail` |
| DELETE | `/ai-guardrail/:guardrailId` | `verifyAiGuardrailAccess` | `deleteAiGuardrail` |
| GET | `/ai-provider/:providerId/ai-guardrails` | `verifyAiProviderAccess` | `listAiGuardrails` |
| GET | `/ai-model/:modelId/ai-guardrails` | `verifyAiModelAccess` | `listAiGuardrails` |
| GET | `/resource/:resourceId/ai-guardrails` (and `/public-resource/...`) | `verifyResourceAccess` | `listAiGuardrails` |
| GET | `/site-resource/:siteResourceId/ai-guardrails` (and `/private-resource/...`) | `verifySiteResourceAccess` | `listAiGuardrails` |
| GET | `/role/:roleId/ai-guardrails` | `verifyRoleAccess` | `listAiGuardrails` |
| GET | `/virtual-api-key/:virtualApiKeyId/ai-guardrails` | `verifyVirtualApiKeyAccess` | `listAiGuardrails` |

The scoped lists return `{ guardrails: AiGuardrailView[] }` (zero or one
entry) and are built by `scopedList` in `listAiGuardrailsForScope.ts`, which
registers every alias path in OpenAPI.

## Blueprints

Public and private resources take an `ai-guardrails` block next to
`ai-budget` (`AiGuardrailsSchema` in `server/lib/blueprints/types.ts`, sync and
export in `server/lib/blueprints/aiGuardrails.ts`). It's declarative: leaving
the block out deletes the resource's guardrail.

## Dashboard

`src/components/AiGuardrailsEditor.tsx` has the editor. Pages with a
Guardrails tab (resources, providers) and the role AI tab render
`AiGuardrailsSection`. The model and virtual API key dialogs stack
`AiGuardrailFields` under their budgets and save with `saveAiGuardrail`.
`/{orgId}/settings/ai-governance` lists every scope with budgets, guardrails or
app settings (`GET /org/:orgId/ai-governance/overview`).

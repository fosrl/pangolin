# AI Gateway Provider Selection

How the AI gateway picks which attached provider handles a request when an
inference resource has more than one AI provider.

**Code:**

- Route → capability binding: `server/routers/aiGateway/createAiGatewayRouter.ts`
- Request pipeline: `server/routers/aiGateway/pipeline.ts` (`selectProvider`)
- Model discovery: `server/routers/aiGateway/v1Models.ts` and
  `server/lib/aiModelDiscovery.ts`
- Tie-break scoring: `server/lib/aiProviderSelection.ts`
- Allow/block matching: `server/lib/aiModelKeyMatch.ts`
- Model catalog: `server/lib/aiModelCatalog.ts`
- Default capabilities per provider type: `server/lib/aiProviderDefaults.ts`

Overlapping model allows are permitted at save time. Selection happens at
request time. If the algorithm cannot confidently pick one provider, the
gateway returns `403` with an ambiguous-provider error.

## Selection Pipeline

Every gateway request runs through these steps in order. Each step narrows
the candidate set. Later steps only run when more than one provider remains.

```
1. Capability filter (native, or translatable when the resource allows it)
2. Allow / block lists
3. Most specific allow pattern
4. Catalog ownership
5. Native format beats translation
6. Provider class preference
7. Ambiguous → error
```

### 1. Capability Filter

The incoming path selects a capability before any provider logic runs.

| Path | Capability |
|------|------------|
| `POST /v1/chat/completions` | `openai_chat` |
| `POST /v1/responses` | `openai_responses` |
| `POST /v1/messages` | `anthropic_messages` |
| `GET /v1/models`, `GET /v1/models/{id}` | `v1_models` |
| Gemini / Vertex / Bedrock routes | their respective capability ids |

Only attached providers that advertise that capability stay in the candidate
set. Default capabilities do not overlap for native OpenAI vs Anthropic:

| Provider type | Default capabilities |
|---------------|----------------------|
| `openai` | `openai_chat`, `openai_responses` |
| `anthropic` | `anthropic_messages`, `v1_models` |
| `openRouter` | `openai_chat` |
| `vercelAiGateway` | `openai_chat`, `openai_responses` |
| `microsoftFoundry` | `openai_chat`, `openai_responses`, `anthropic_messages`, `v1_models` |
| `custom` | whatever was configured |

#### Translation

When the resource has **API translation** on (`allowAiTranslation`, set per
public or private inference resource), a provider that does not speak the
client's format still stays a candidate if it speaks one the gateway can
translate into. The client formats that can be translated are `openai_chat`,
`openai_responses`, `anthropic_messages`, `gemini_generate_content`,
`google_generate_content` and `bedrock_converse`. The provider formats they
can be translated into are those plus `google_raw_predict` and
`bedrock_model_invoke`, which only serve Claude models.

For each provider the gateway picks one provider format with
`pickUpstreamCapability` (`src/lib/aiTranslationSupport.ts`): the client's
own format when the provider speaks it, else the first format in the client
format's preference list that the provider supports. The converters live in
`server/lib/aiTranslation/`.

Translation is free in every edition. It only changes the request and
response shapes: usage and logs are read from the provider's raw response in
the provider's format (`aiSessionLog.upstreamCapability` records it), and
translated responses carry `x-pangolin-translated: <client>-><provider>` plus
`x-pangolin-dropped-params` when parameters were dropped. A provider with
`dropUnsupportedParams` off rejects requests that use parameters its format
can't carry, instead of dropping them.

A model row with an **upstream model id** (`aiModels.upstreamModelKey`) is
an alias: clients ask for `modelKey`, the provider is sent
`upstreamModelKey`. This applies to passthrough requests too.

Some provider formats (Anthropic Messages, Claude on Bedrock Invoke and
Vertex rawPredict) require `max_tokens`, which OpenAI and Gemini clients
usually leave out. The gateway then sends (`server/lib/aiDefaultMaxTokens.ts`):

1. the model row's `defaultMaxTokens`, if set
2. else the model's output limit from the provider's catalog, at most
   `ai.gateway.non_streaming_max_tokens_cap` (default 32000) for
   non-streaming requests
3. else `ai.gateway.default_max_tokens` (default 4096)

Bedrock Converse doesn't require it, so the gateway sends one there only
when thinking is on.

How translation treats some features:

These rules follow LiteLLM (the reference for provider quirks) and
Anthropic's docs. The model rules are in `aiTranslation/modelFamily.ts`.

- **Claude Code / Anthropic clients on Bedrock Invoke or Vertex rawPredict**
  aren't converted: both platforms take Anthropic's own body, so only the
  wrapper changes (`aiTranslation/anthropicPlatform.ts`). On Bedrock, fields
  outside its allowlist (`service_tier`, `container`, `mcp_servers`,
  top-level `cache_control`, ...) are dropped and count as unsupported;
  context-management edits Bedrock lacks are dropped; `eager_input_streaming`
  on tools becomes the fine-grained tool streaming beta. On both, an older
  top-level `output_format` moves into `output_config.format`, and
  `output_config.effort` is dropped on models without effort.
- **Beta flags** (`anthropic-beta`) are mapped with LiteLLM's per-platform
  tables (some flags are renamed, unknown ones dropped): in the body
  (`anthropic_beta`) for Bedrock; for Vertex in the body, except a few
  header-only flags. `ai.gateway.anthropic_betas.{bedrock,vertex}` replaces
  a table. Flags left out are listed in `x-pangolin-dropped-params` but never
  cause a rejection.
- **Prompt caching**: Anthropic `cache_control` markers (on Anthropic
  requests, and on OpenAI Chat content parts, messages and tools) are
  carried through to Anthropic, Bedrock Invoke, Vertex and Bedrock Converse
  (`cachePoint`, Claude and Nova only). On Bedrock (Invoke and Converse)
  `scope` is removed and a `ttl` is kept only on Claude 4.5+, which accept
  one. OpenAI and Gemini cache automatically, so markers are dropped there.
- **Structured output** (`json_schema`): native `output_config.format` for
  Claude 4.5+ on every platform, with the schema adjusted to what Anthropic
  enforces (`additionalProperties: false`, `oneOf` as `anyOf`, unsupported
  keywords and string formats moved to the description). A schema with an
  open object, or an older model, uses a `json_response` tool instead, forced
  only when thinking is off. Converse always uses the tool.
- **Reasoning** on Claude (all platforms, `aiTranslation/claudeThinking.ts`):
  4.6+ get adaptive thinking with an `output_config.effort` level and the
  effort beta flag (levels the model lacks step down: `xhigh` needs 4.7+,
  `max` isn't on Opus 4.5). A client's thinking budget is kept on 4.6 and
  turned into an effort level on 4.7+, which reject budgets. Older models
  get a thinking budget below max_tokens. Whether a model takes a reasoning
  setting at all comes from the catalog's `reasoning` flag, with a model-id
  guess when it has none. Thinking stays off for a request that continues a
  tool loop whose history has no thinking blocks (Claude rejects it).
- **Streaming tool calls** stream live. When a provider interleaves several
  calls, the first streams live and the rest are sent whole after it.
- **Cost** is priced by the model in the provider's response, else the
  model sent upstream (an alias's target), else the requested id. Requests
  with usage but no price log a warning (once an hour per model).

### 2. Allow / Block Lists

For each remaining provider, the gateway resolves the effective allow and
block patterns:

- **`inherit`**: use the provider's own model lists
- **`select`**: use the resource-selected subset of those lists

A candidate is kept only if `isAllowedByLists(requestedModel, allows, blocks)`
passes:

1. At least one allow pattern must match
2. No block pattern may match

Patterns support `*` and `?` globs (`gpt-*`, `claude-3-5-sonnet-?`).

### 3. Most Specific Allow Pattern

Among providers that allow the model, keep those whose matching allow
pattern is most specific:

1. Exact keys beat patterns
2. Fewer wildcard characters win
3. Longer literal length wins

Example: `gpt-4o` beats `gpt-*` beats `*`.

### 4. Catalog Ownership

When specificity is tied (common with multiple `*` allows), score each
provider against the known model catalog:

| Score | Meaning |
|------:|---------|
| 2 | Typed provider whose catalog contains the model (`openai` → openai catalog, `anthropic` → anthropic, etc.) |
| 1 | Aggregator or custom (`openRouter`, `vercelAiGateway`, `custom`) and the model exists somewhere in the catalog |
| 0 | No ownership signal (typed catalog miss, or unknown model on aggregator/custom) |

Model id lookup tries the raw id, then a stripped `vendor/model` form
(e.g. `openai/gpt-4o` → also try `gpt-4o`).

Typed providers map to catalog providers as:

| Provider type | Catalog |
|---------------|---------|
| `openai` | `openai` |
| `anthropic` | `anthropic` |
| `googleGemini` | `gemini` |
| `vertexAi` | `vertex` |
| `bedrock` | `bedrock` |
| `microsoftFoundry` | `azure` |
| `openRouter` / `vercelAiGateway` / `custom` | none (aggregator/custom path) |

### 5. Native Format Beats Translation

If still tied, providers that speak the client's format natively win over
ones that would need translation. This step only matters when the resource
allows translation.

### 6. Provider Class Preference

If catalog ownership is still tied, prefer:

| Rank | Class |
|-----:|-------|
| 2 | Native typed provider (`openai`, `anthropic`, `googleGemini`, …) |
| 1 | Aggregator (`openRouter`, `vercelAiGateway`) |
| 0 | `custom` |

### 7. Ambiguous Error

If more than one distinct provider remains after all steps, the gateway
rejects the request:

```
Model "<id>" is ambiguous across multiple AI providers on this resource
```

Typical remaining ties: two OpenAI-type providers both with `*`, or two
customs advertising the same capability for an unknown model.

## Model Discovery Is Not Selection

`GET /v1/models` and `GET /v1/models/{id}` (`v1_models`) skip steps 3-6
entirely. There is no requested model to disambiguate on, so the gateway does
not pick one provider - it returns the **union** of what every attached
provider advertising `v1_models` would accept, deduplicated by model id
(lowest `providerId` wins a collision).

Discovery is answered from the gateway's own view of the allow/block lists
rather than proxied, so a model an allow/block list forbids is never
advertised, and providers that expose no `/v1/models` endpoint of their own
still get a working listing.

Each provider's candidate ids come from three places:

| Source | Contributes |
|--------|-------------|
| Exact (non-wildcard) allow entries | the model key itself |
| The model catalog for the provider's type | every catalog id matching an allow pattern |
| The provider's upstream `GET /v1/models`, when `discoverModels` is on | every id the endpoint reports, matching an allow pattern |

All three sources are then filtered through the same
`isAllowedByLists(id, allows, blocks)` check step 2 applies, so a block pattern
hides a model from discovery exactly as it would reject it at request time.

The catalog source is what makes a wildcard allow such as `claude-*`
enumerable. Provider types with no catalog mapping (`openRouter`,
`vercelAiGateway`, `custom`) have nothing to expand against, so a wildcard
allow on those types lists nothing - **add exact allow entries to make their
models discoverable, or enable model discovery for the provider.**

### Discovery from the provider

A provider with `discoverModels` set asks its own `GET /v1/models` (joined onto
`upstreamUrl`) and treats the answer as a third candidate source. It is meant
for endpoints with no catalog of their own: a self-hosted vLLM, llama.cpp or
Ollama box, or any OpenAI-compatible server whose model list changes with what
is loaded.

- The call uses the provider's auth type, API key, custom headers and
  `skipTlsVerification`, so it authenticates exactly like inference does. A
  provider routed through site targets has no upstream URL and cannot discover.
- Ids are cached in memory for five minutes, keyed by the provider id and
  invalidated by any provider edit. Failures are cached for 30 seconds, so a
  host that just woke up is not invisible for the whole TTL, and one upstream
  call is shared by concurrent listings.
- Discovery is additive: exact allow entries keep listing even when the
  upstream is unreachable (an inference host that sleeps), so a known model
  stays advertised.
- The same ids feed the model picker on the provider's Models page, which is
  where an administrator adds them to the allow list.

Discovered ids carry no catalog data, so they report `null` token limits and
capabilities - see below.

### Where each field comes from

Token limits and capability flags can't be derived from an allow/block list.
They come from the model catalog (`server/lib/aiModelCatalog.ts`), which the
Fossorial API builds from LiteLLM:

| Field | Source |
|-------|--------|
| `max_input_tokens` | catalog `limits.input` |
| `max_tokens` | catalog `limits.output` |
| `capabilities` | catalog flags, mapped to the Models API shape by `capabilitiesFromCatalog` |
| `display_name` | the configured model row's name, else the model id |
| `created_at` | the configured model row's timestamp, else the epoch |

A model the catalog doesn't know (an exact allow entry for a fine-tune, say)
reports `null` for all three metadata fields. The Models API declares them
nullable, so that is a valid answer rather than a broken one.

The catalog's flags are coarser than the Models API describes: it carries a
single `reasoning` flag with no way to distinguish adaptive from
`budget_tokens`-style thinking, and nothing at all for batch, citations, code
execution, PDF input, or context management. Anything it reports as unknown
(`null`) is surfaced as unsupported rather than invented, so `capabilities`
understates rather than overstates what a model can do.

The gateway does **not** query the provider's own `/v1/models` for a provider
with discovery off. Discovery is then answered entirely from local state.

Results are ordered newest-first with the id as tie-break, and paginated with
Anthropic's `limit` / `after_id` / `before_id` semantics (default 20, max
1000).

## Examples

Assume each provider below is attached and enabled on the same inference
resource.

### Example A: OpenAI + Anthropic, Both `*`

| Provider | Allow | Capabilities |
|----------|-------|--------------|
| OpenAI | `*` | `openai_chat`, `openai_responses` |
| Anthropic | `*` | `anthropic_messages` |

**Request:** `POST /v1/chat/completions` with `model: "gpt-4o"`

1. Capability → only OpenAI remains
2. Allow → OpenAI matches `*`
3. Result → **OpenAI**

Anthropic never reaches pattern or catalog scoring. Capability alone decides.

**Request:** `POST /v1/messages` with `model: "claude-3-5-sonnet-latest"`

1. Capability → only Anthropic remains
2. Result → **Anthropic**

### Example B: OpenAI + OpenRouter, Both `*`

| Provider | Allow | Capabilities |
|----------|-------|--------------|
| OpenAI | `*` | `openai_chat`, … |
| OpenRouter | `*` | `openai_chat` |

**Request:** `POST /v1/chat/completions` with `model: "gpt-4o"`

1. Capability → both remain (`openai_chat`)
2. Allow → both match `*`
3. Specificity → tie (`*` vs `*`)
4. Catalog → OpenAI scores `2` (owns `gpt-4o`); OpenRouter scores `1`
5. Result → **OpenAI**

### Example C: OpenRouter Only Serving a Claude Model Over OpenAI Chat

| Provider | Allow | Capabilities |
|----------|-------|--------------|
| OpenRouter | `*` | `openai_chat` |

**Request:** `POST /v1/chat/completions` with `model: "anthropic/claude-3.5-sonnet"`

1. Capability → OpenRouter remains
2. Only one candidate → **OpenRouter**

No tie-breaking needed.

### Example D: OpenAI (`gpt-*`) + OpenRouter (`*`)

| Provider | Allow |
|----------|-------|
| OpenAI | `gpt-*` |
| OpenRouter | `*` |

**Request:** `model: "gpt-4o"` on `openai_chat`

1. Capability → both
2. Allow → both match
3. Specificity → OpenAI's `gpt-*` beats OpenRouter's `*`
4. Result → **OpenAI**

Catalog scoring is not needed because specificity already unique'd the set.

### Example E: OpenAI + Anthropic With Overlapping Custom Capabilities

Someone grants Anthropic `openai_chat` as well (non-default).

| Provider | Allow | Capabilities |
|----------|-------|--------------|
| OpenAI | `*` | `openai_chat`, … |
| Anthropic | `*` | `anthropic_messages`, `openai_chat` |

**Request:** `POST /v1/chat/completions` with `model: "gpt-4o"`

1. Capability → both remain
2. Allow → both match `*`
3. Specificity → tie
4. Catalog → OpenAI `2`, Anthropic `0` (`gpt-4o` is not in the anthropic catalog)
5. Result → **OpenAI**

### Example F: Two Aggregators, Known Model

| Provider | Allow |
|----------|-------|
| OpenRouter | `*` |
| Vercel AI Gateway | `*` |

**Request:** `model: "gpt-4o"` on `openai_chat`

1. Capability → both
2. Allow / specificity → tie
3. Catalog → both score `1` (known model, no typed owner in the set)
4. Class → both aggregators (rank `1`) → still tied
5. Result → **ambiguous error**

Attach a native OpenAI provider (or narrow one aggregator's allow list) to
make this determinable.

### Example G: Two OpenAI Providers, Both `*`

| Provider | Type | Allow |
|----------|------|-------|
| OpenAI Prod | `openai` | `*` |
| OpenAI Staging | `openai` | `*` |

**Request:** `model: "gpt-4o"`

1–5 all leave both candidates (same capability, same specificity, same
catalog ownership, same class).

Result → **ambiguous error**

Disambiguate with different allow patterns, disable one attachment, or
split across resources.

### Example H: Unknown Model Across Native + Aggregator

| Provider | Allow |
|----------|-------|
| OpenAI | `*` |
| OpenRouter | `*` |

**Request:** `model: "my-fine-tune-v3"` (not in catalog)

1. Capability → both
2. Allow / specificity → tie
3. Catalog → both score `0` (typed miss + unknown aggregator model)
4. Class → OpenAI (`2`) beats OpenRouter (`1`)
5. Result → **OpenAI**

## Practical Guidance

- Native OpenAI + Anthropic with `*` is safe. Different default APIs never
  collide.
- OpenAI + OpenRouter with `*` is usually fine for catalog-known OpenAI
  models. Native wins.
- Prefer specific allow patterns (`gpt-4o`, `gpt-*`) when two providers share
  a capability.
- Two providers of the same type both using `*` will stay ambiguous. Narrow
  at least one allow list.
- Custom providers only win ties when no stronger native/aggregator signal
  remains.

## Related Behavior

- **Saving providers on a resource does not reject overlapping allows.**
  Collisions are resolved (or rejected) per request.
- Budgets, auth, and upstream URL / target routing run after a single
  provider has been selected.

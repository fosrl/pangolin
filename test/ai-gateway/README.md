# AI gateway live tests

Manual tests that send real requests through a running AI gateway to real
providers. They catch what unit tests can't: a provider changing its API,
retiring a model, or adding a rule (for example newer OpenAI models refusing
function tools with reasoning on Chat Completions).

They are not part of `npm test` or CI. They need a deployed gateway, provider
keys and money (a full run with cheap models costs a few cents), and model
answers vary. Run them before a release and after changing
`server/lib/aiTranslation/` or `server/routers/aiGateway/`.

## Setup

1. Create an AI Gateway resource, attach the providers you want to test, and
   turn on **Allow API Translation**.
2. Create a virtual API key for the resource.
3. Copy `config.example.json` to `config.json` (gitignored) and set
   `gatewayUrl` and `apiKey`.
4. Set each target's `model` to a current, cheap model of that provider, and
   `enabled: false` on targets whose provider isn't attached. Each model must
   be served by one provider only: if two attached providers serve the same id
   the gateway can't tell them apart. Give such targets their own resource
   (`gatewayUrl` / `apiKey` on the target) or a provider-specific id, such as
   `claude-haiku-5-5@default` for Vertex.

To skip Traefik and auth and call a local gateway on port 3005, fill in
`direct` (see its `_help`).

## Running

```sh
npm run test:ai-gateway                       # smoke test, no dependencies
npm run test:ai-gateway -- --target openai    # one provider
npm run test:ai-gateway -- --client gemini --test tool
npm run test:ai-gateway:sdk                   # Vercel AI SDK test
```

`smoke.mjs` sends hand-written requests in every client format (OpenAI Chat,
OpenAI Responses, Anthropic Messages, Gemini, Bedrock Converse) to every
target: text, tool calls, tool results, structured output and reasoning, each
streamed and not. Failures are written to `results/` with the full request
and response.

`ai-sdk.mjs` does the same through the Vercel AI SDK's provider packages, with
multi-step tool loops the SDK runs itself. `npm run test:ai-gateway:sdk`
installs its dependencies into this folder first.

Both print a pass/fail table per target and client format, and exit non-zero
when anything fails. Each result shows the translation used, for example
`openai_chat->anthropic_messages`, or `native` for passthrough.

## Reading failures

- `HTTP 404` naming the model: the model was retired or isn't available to
  the account. Pick a current one.
- `HTTP 401` from the provider: the provider's key on Pangolin is wrong.
- `ambiguous across multiple AI providers`: two attached providers serve the
  model id. See setup step 4.
- A provider `400` on a translated request is usually a real translation bug.
  Check whether the same test passes natively (`--client` matching the
  provider's own format).

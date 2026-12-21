import { z } from "zod";
import type { OperationKey } from "../operations";
import { compact, defineTool, orgIdInput, type AnyTool } from "../tool";
import { operationTool } from "./factory";
import { resourceLink } from "./publicResources";

const DOCS = {
    overview: "https://docs.pangolin.net/manage/ai/overview",
    providers: "https://docs.pangolin.net/manage/ai/providers/overview",
    providerConfig:
        "https://docs.pangolin.net/manage/ai/providers/configuration",
    routing: "https://docs.pangolin.net/manage/ai/providers/model-routing",
    publicResource:
        "https://docs.pangolin.net/manage/resources/public/ai-gateway",
    budgets: "https://docs.pangolin.net/manage/ai/budgets",
    virtualKeys: "https://docs.pangolin.net/manage/ai/virtual-api-keys",
    catalog: "https://docs.pangolin.net/manage/ai/model-catalog"
};

const CREATE_RESOURCE: OperationKey = "PUT /org/{orgId}/public-resource";

const listProviders = operationTool({
    name: "list_ai_providers",
    title: "List AI providers",
    description: `List the AI providers (upstream model APIs such as OpenAI, Anthropic, Gemini, Bedrock, Vertex, OpenRouter or a custom endpoint) connected to an organization's AI gateway. Docs: ${DOCS.providers}`,
    kind: "read",
    op: "GET /org/{orgId}/ai-providers"
});

const getProvider = defineTool({
    name: "get_ai_provider",
    title: "Get AI provider",
    description:
        "Get an AI provider's settings: type, upstream URL, auth, API formats (capabilities) and routing (keys are not returned). Pass providerId, or orgId and the niceId from a dashboard URL.",
    kind: "read",
    operations: [
        "GET /ai-provider/{providerId}",
        "GET /org/{orgId}/ai-provider/{niceId}"
    ],
    input: () =>
        z.object({
            providerId: z.number().int().positive().optional(),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable provider ID; needs orgId too.")
        }),
    run: async ({ providerId, orgId, niceId }, ctx) => {
        if (providerId) {
            return ctx.api.call("GET /ai-provider/{providerId}", {
                params: { providerId }
            });
        }
        if (orgId && niceId) {
            return ctx.api.call("GET /org/{orgId}/ai-provider/{niceId}", {
                params: { orgId, niceId }
            });
        }
        throw new Error("Pass providerId, or orgId and niceId");
    }
});

const createProvider = operationTool({
    name: "create_ai_provider",
    title: "Connect an AI provider",
    description: `Connect an upstream model API once for the organization, then attach it to AI gateway resources. type picks the vendor (openai, anthropic, googleGemini, vertexAi, bedrock, microsoftFoundry, openRouter, vercelAiGateway, or custom for any compatible endpoint such as Ollama or vLLM); apiKey is stored encrypted. routingMode "target" sends traffic through a site (for self-hosted models or a fixed egress IP) using provider targets. Docs: ${DOCS.providerConfig}`,
    kind: "write",
    op: "PUT /org/{orgId}/ai-provider"
});

const updateProvider = operationTool({
    name: "update_ai_provider",
    title: "Update AI provider",
    description:
        "Change an AI provider's name, upstream URL, key, auth, headers, capabilities or enabled state. Only the fields you pass change.",
    kind: "write",
    idempotent: true,
    op: "POST /ai-provider/{providerId}"
});

const deleteProvider = operationTool({
    name: "delete_ai_provider",
    title: "Delete AI provider",
    description:
        "Delete an AI provider; resources using it can no longer reach its models.",
    kind: "destructive",
    op: "DELETE /ai-provider/{providerId}"
});

const listModels = operationTool({
    name: "list_ai_models",
    title: "List a provider's models",
    description: `List the models configured on an AI provider, with their allow/block list. Docs: ${DOCS.routing}`,
    kind: "read",
    op: "GET /ai-provider/{providerId}/models"
});

const listCatalogModels = operationTool({
    name: "list_ai_catalog_models",
    title: "List known models",
    description: `List the models Pangolin knows for a provider type, with pricing used for budgets. Use it to find exact model keys. Docs: ${DOCS.catalog}`,
    kind: "read",
    op: "GET /org/{orgId}/ai-catalog-models"
});

const listProviderCatalogModels = operationTool({
    name: "list_ai_provider_catalog_models",
    title: "List known models for a provider",
    description: `List the models Pangolin knows for an existing provider's type, to find exact model keys before create_ai_model. Filter with query. Docs: ${DOCS.catalog}`,
    kind: "read",
    op: "GET /ai-provider/{providerId}/catalog-models"
});

const getModel = operationTool({
    name: "get_ai_model",
    title: "Get model",
    description:
        "Get one provider model: its key, upstream key, allow/block list and enabled state.",
    kind: "read",
    op: "GET /ai-model/{modelId}"
});

const listProviderTargets = operationTool({
    name: "list_ai_provider_targets",
    title: "List AI provider targets",
    description: `List the targets of an AI provider with routingMode "target": the host and port on a site that its traffic goes through (a self-hosted model server, or a fixed egress IP). Docs: ${DOCS.routing}`,
    kind: "read",
    op: "GET /ai-provider/{providerId}/targets"
});

const createProviderTarget = operationTool({
    name: "create_ai_provider_target",
    title: "Add AI provider target",
    description: `Send an AI provider's traffic through a site: siteId (from list_sites), the host (ip) and port the model server listens on there, and optional health check settings (hc*). The provider needs routingMode "target". Docs: ${DOCS.routing}`,
    kind: "write",
    op: "PUT /ai-provider/{providerId}/target"
});

const createModel = operationTool({
    name: "create_ai_model",
    title: "Add a model to a provider",
    description: `Add a model to an AI provider's allow or block list (listType). modelKey is what clients ask for; upstreamModelKey is the provider's name for it when different. Docs: ${DOCS.routing}`,
    kind: "write",
    op: "PUT /ai-provider/{providerId}/model"
});

const updateModel = operationTool({
    name: "update_ai_model",
    title: "Update model",
    description: "Change a provider model's key, name, list or enabled state.",
    kind: "write",
    idempotent: true,
    op: "POST /ai-model/{modelId}"
});

const deleteModel = operationTool({
    name: "delete_ai_model",
    title: "Delete model",
    description: "Remove a model from its provider.",
    kind: "destructive",
    op: "DELETE /ai-model/{modelId}"
});

const createAiGatewayResource = defineTool({
    name: "create_ai_gateway_resource",
    title: "Publish an AI gateway",
    description: `Publish an AI gateway on a domain: one endpoint that coding agents and AI apps (Claude Code, Codex, Open WebUI...) use with a virtual API key instead of your providers' keys, with per-user access, model routing, budgets and logs. Attach providers from list_ai_providers. For access from connected devices only, use create_private_ai_gateway_resource. Docs: ${DOCS.publicResource}`,
    kind: "write",
    operations: [CREATE_RESOURCE],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field(CREATE_RESOURCE, "name"),
            domainId: c.field(CREATE_RESOURCE, "domainId"),
            subdomain: c.field(CREATE_RESOURCE, "subdomain"),
            aiProviders: c.field(CREATE_RESOURCE, "aiProviders"),
            allowAiTranslation: c.field(CREATE_RESOURCE, "allowAiTranslation")
        }),
    run: async (input, ctx, raw) => {
        const resource = await ctx.api.call(CREATE_RESOURCE, {
            params: { orgId: input.orgId },
            body: compact({
                name: input.name,
                http: true,
                protocol: "tcp",
                mode: "inference",
                domainId: input.domainId,
                subdomain: input.subdomain,
                aiProviders: raw.aiProviders,
                allowAiTranslation: input.allowAiTranslation
            })
        });
        return {
            resource: {
                resourceId: resource.resourceId,
                niceId: resource.niceId,
                name: resource.name
            },
            url: resource.fullDomain
                ? `https://${resource.fullDomain}`
                : undefined,
            next: "Create virtual API keys for its users (create_virtual_api_key) and point clients at the URL. Client setup guides: https://docs.pangolin.net/manage/ai/configure-ai-clients/claude",
            dashboard: resourceLink(ctx, input.orgId, resource.niceId)
        };
    }
});

const listBudgets = operationTool({
    name: "list_ai_budgets",
    title: "List AI budgets",
    description: `List AI spending/token budgets and how much of each is used. Docs: ${DOCS.budgets}`,
    kind: "read",
    op: "GET /org/{orgId}/ai-budgets"
});

const createBudget = operationTool({
    name: "create_ai_budget",
    title: "Create AI budget",
    description: `Cap estimated USD spend or tokens per period, for the whole org or scoped to one provider, model, resource, role or virtual key. enforcement decides whether going over blocks requests or only alerts. Docs: ${DOCS.budgets}`,
    kind: "write",
    op: "PUT /org/{orgId}/ai-budget"
});

const updateBudget = operationTool({
    name: "update_ai_budget",
    title: "Update AI budget",
    description:
        "Change an AI budget's amount, period, enforcement or enabled state.",
    kind: "write",
    idempotent: true,
    op: "POST /ai-budget/{budgetId}"
});

const deleteBudget = operationTool({
    name: "delete_ai_budget",
    title: "Delete AI budget",
    description: "Delete an AI budget.",
    kind: "destructive",
    op: "DELETE /ai-budget/{budgetId}"
});

const listVirtualKeys = operationTool({
    name: "list_virtual_api_keys",
    title: "List virtual API keys",
    description: `List the organization's manual virtual API keys: keys AI clients use against public AI gateway resources, attributed to a user and limited to chosen resources. Docs: ${DOCS.virtualKeys}`,
    kind: "read",
    op: "GET /org/{orgId}/virtual-api-keys"
});

const createVirtualKey = operationTool({
    name: "create_virtual_api_key",
    title: "Create virtual API key",
    description: `Create a virtual API key for AI clients: attribute it to a user (userId) for logs and budgets, limit it to resources (or allResources), optionally expire it (validForSeconds) and email it. The key is returned once. Docs: ${DOCS.virtualKeys}`,
    kind: "write",
    op: "PUT /org/{orgId}/virtual-api-key"
});

const deleteVirtualKey = operationTool({
    name: "delete_virtual_api_key",
    title: "Delete virtual API key",
    description: "Revoke a virtual API key; clients using it stop working.",
    kind: "destructive",
    op: "DELETE /virtual-api-key/{virtualApiKeyId}"
});

// --- which providers and models a resource offers ---------------------------------------

const resourceKind = z
    .enum(["public", "private"])
    .describe(
        "public: an AI gateway public resource (resourceId); private: a private AI gateway resource (siteResourceId)."
    );

const RESOURCE_AI = {
    public: {
        providers: "GET /public-resource/{resourceId}/ai-providers",
        models: "GET /public-resource/{resourceId}/ai-models",
        setProviders: "POST /public-resource/{resourceId}/ai-providers",
        addProvider: "POST /public-resource/{resourceId}/ai-providers/add",
        removeProvider:
            "POST /public-resource/{resourceId}/ai-providers/remove",
        setModels: "POST /public-resource/{resourceId}/ai-models",
        addModel: "POST /public-resource/{resourceId}/ai-models/add",
        removeModel: "POST /public-resource/{resourceId}/ai-models/remove",
        param: "resourceId"
    },
    private: {
        providers: "GET /private-resource/{siteResourceId}/ai-providers",
        models: "GET /private-resource/{siteResourceId}/ai-models",
        setProviders: "POST /private-resource/{siteResourceId}/ai-providers",
        addProvider: "POST /private-resource/{siteResourceId}/ai-providers/add",
        removeProvider:
            "POST /private-resource/{siteResourceId}/ai-providers/remove",
        setModels: "POST /private-resource/{siteResourceId}/ai-models",
        addModel: "POST /private-resource/{siteResourceId}/ai-models/add",
        removeModel: "POST /private-resource/{siteResourceId}/ai-models/remove",
        param: "siteResourceId"
    }
} as const satisfies Record<string, Record<string, string> & { param: string }>;

type ResourceAiOp = Exclude<keyof (typeof RESOURCE_AI)["public"], "param">;

const resourceAiOps = (...names: ResourceAiOp[]) =>
    names.flatMap((n) => [RESOURCE_AI.public[n], RESOURCE_AI.private[n]]);

const resourceAiParams = (of: "public" | "private", id: number) => ({
    [RESOURCE_AI[of].param]: id
});

const getResourceAiAccess = defineTool({
    name: "get_resource_ai_access",
    title: "Get an AI gateway resource's providers and models",
    description: `Show which AI providers an AI gateway resource offers and which models: each attached provider with its accessMode (inherit: the provider's own allow/block list; select: the resource picks models), and the models the resource selected. Docs: ${DOCS.routing}`,
    kind: "read",
    operations: resourceAiOps("providers", "models"),
    input: () =>
        z.object({
            of: resourceKind,
            id: z.number().int().positive()
        }),
    run: async ({ of, id }, ctx) => {
        const params = resourceAiParams(of, id);
        const [providers, models] = await Promise.all([
            ctx.api.call(RESOURCE_AI[of].providers, { params }),
            ctx.api.call(RESOURCE_AI[of].models, { params })
        ]);
        return {
            providers: (providers as any)?.providers ?? providers,
            models: (models as any)?.models ?? models
        };
    }
});

const setResourceAiProviders = defineTool({
    name: "set_resource_ai_providers",
    title: "Set an AI gateway resource's providers",
    description: `Change which AI providers an AI gateway resource offers. Pass providers to replace the whole list (each with accessMode inherit or select), or add / remove to attach or detach single providers (attached in inherit mode). At least one provider must stay attached. Docs: ${DOCS.routing}`,
    kind: "destructive",
    idempotent: true,
    operations: resourceAiOps(
        "setProviders",
        "addProvider",
        "removeProvider",
        "providers"
    ),
    input: (c) =>
        z.object({
            of: resourceKind,
            id: z.number().int().positive(),
            providers: c
                .field(RESOURCE_AI.public.setProviders, "providers")
                .optional(),
            add: z
                .array(z.number().int().positive())
                .optional()
                .describe("providerIds to attach."),
            remove: z
                .array(z.number().int().positive())
                .optional()
                .describe("providerIds to detach.")
        }),
    run: async ({ of, id, providers, add, remove }, ctx) => {
        const params = resourceAiParams(of, id);
        const ops = RESOURCE_AI[of];
        if (providers !== undefined) {
            await ctx.api.call(ops.setProviders, {
                params,
                body: { providers }
            });
        }
        for (const providerId of add ?? []) {
            await ctx.api.call(ops.addProvider, {
                params,
                body: { providerId }
            });
        }
        for (const providerId of remove ?? []) {
            await ctx.api.call(ops.removeProvider, {
                params,
                body: { providerId }
            });
        }
        return ctx.api.call(ops.providers, { params });
    }
});

const setResourceAiModels = defineTool({
    name: "set_resource_ai_models",
    title: "Set an AI gateway resource's models",
    description: `Choose the models an AI gateway resource offers from its providers in select mode. Pass models to replace the whole selection ([] denies every model of select-mode providers), or add / remove for single models. modelIds come from list_ai_models; listType must match the model's list on its provider. Docs: ${DOCS.routing}`,
    kind: "destructive",
    idempotent: true,
    operations: resourceAiOps("setModels", "addModel", "removeModel", "models"),
    input: (c) =>
        z.object({
            of: resourceKind,
            id: z.number().int().positive(),
            models: c.field(RESOURCE_AI.public.setModels, "models").optional(),
            add: z
                .array(
                    z.object({
                        modelId: z.number().int().positive(),
                        listType: z.enum(["allow", "block"]).optional()
                    })
                )
                .optional(),
            remove: z
                .array(z.number().int().positive())
                .optional()
                .describe("modelIds to take out of the selection.")
        }),
    run: async ({ of, id, models, add, remove }, ctx) => {
        const params = resourceAiParams(of, id);
        const ops = RESOURCE_AI[of];
        if (models !== undefined) {
            await ctx.api.call(ops.setModels, { params, body: { models } });
        }
        for (const model of add ?? []) {
            await ctx.api.call(ops.addModel, { params, body: compact(model) });
        }
        for (const modelId of remove ?? []) {
            await ctx.api.call(ops.removeModel, {
                params,
                body: { modelId }
            });
        }
        return ctx.api.call(ops.models, { params });
    }
});

export const aiGatewayTools: AnyTool[] = [
    listProviders,
    getProvider,
    createProvider,
    updateProvider,
    deleteProvider,
    listModels,
    listCatalogModels,
    listProviderCatalogModels,
    getModel,
    listProviderTargets,
    createProviderTarget,
    getResourceAiAccess,
    setResourceAiProviders,
    setResourceAiModels,
    createModel,
    updateModel,
    deleteModel,
    createAiGatewayResource,
    listBudgets,
    createBudget,
    updateBudget,
    deleteBudget,
    listVirtualKeys,
    createVirtualKey,
    deleteVirtualKey
];

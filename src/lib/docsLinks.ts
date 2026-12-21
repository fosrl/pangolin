import type { PrivateResourceMode } from "@app/lib/privateResourceForm";
import type { AiProviderType } from "@app/lib/aiProviderDefaults";

/** Docs page for each public resource type, for `LearnMoreLink`. */
export const PUBLIC_RESOURCE_TYPE_DOCS = {
    http: "/manage/resources/public/http-https",
    inference: "/manage/resources/public/ai-gateway",
    ssh: "/manage/resources/public/ssh",
    rdp: "/manage/resources/public/rdp",
    vnc: "/manage/resources/public/vnc",
    tcp: "/manage/resources/public/raw-resources",
    udp: "/manage/resources/public/raw-resources"
} as const;

export type PublicResourceType = keyof typeof PUBLIC_RESOURCE_TYPE_DOCS;

/** Docs page for each private resource mode, for `LearnMoreLink`. */
export const PRIVATE_RESOURCE_MODE_DOCS: Record<PrivateResourceMode, string> = {
    host: "/manage/resources/private/host",
    cidr: "/manage/resources/private/cidr",
    http: "/manage/resources/private/private-http",
    ssh: "/manage/resources/private/ssh",
    inference: "/manage/resources/private/ai-gateway",
    gateway: "/manage/resources/private/exit-node"
};

/** Docs page for each AI provider type, for `LearnMoreLink`. */
export const AI_PROVIDER_TYPE_DOCS: Record<AiProviderType, string> = {
    openai: "/manage/ai/providers/openai",
    anthropic: "/manage/ai/providers/anthropic",
    googleGemini: "/manage/ai/providers/google-gemini",
    vertexAi: "/manage/ai/providers/vertex-ai",
    bedrock: "/manage/ai/providers/bedrock",
    microsoftFoundry: "/manage/ai/providers/microsoft-foundry",
    openRouter: "/manage/ai/providers/open-router",
    vercelAiGateway: "/manage/ai/providers/vercel-ai-gateway",
    custom: "/manage/ai/providers/custom"
};

/** Docs for the sections of an AI provider's settings. */
export const AI_PROVIDER_SECTION_DOCS = {
    network: "/manage/ai/providers/configuration#routing",
    authentication: "/manage/ai/providers/configuration#auth-type",
    models: "/manage/ai/providers/model-routing",
    budget: "/manage/ai/budgets"
} as const;

/**
 * Docs for AI governance: the overview page, and the budgets, guardrails and
 * AI app sections wherever they show up. guardrails, apps and governance are
 * planned pages in the docs repo (content/docs/manage/ai/) and are not
 * written yet.
 */
export const AI_GOVERNANCE_DOCS = {
    governance: "/manage/ai/governance",
    budgets: "/manage/ai/budgets",
    guardrails: "/manage/ai/guardrails",
    apps: "/manage/ai/ai-apps",
    approval: "/manage/ai/ai-apps#require-approval"
} as const;

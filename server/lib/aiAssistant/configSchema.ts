import { z } from "zod";
import { getEnvOrYaml } from "@server/lib/getEnvOrYaml";

/**
 * The `ai_assistant` section of config.yml: the "Ask Pangolin AI" chat panel
 * in the dashboard sidebar, on every edition and on Pangolin Cloud. Left out
 * (or enabled: false), the assistant is off.
 */
export const AI_ASSISTANT_APPROVAL_MODES = [
    "always",
    "user_choice",
    "never"
] as const;
export type AiAssistantApprovalMode =
    (typeof AI_ASSISTANT_APPROVAL_MODES)[number];

export const aiAssistantConfigSchema = z.object({
    enabled: z.boolean().optional().default(true),
    provider: z.enum(["anthropic", "openai", "google", "openai-compatible"]),
    model: z.string().min(1),
    api_key: z
        .string()
        .optional()
        .transform(getEnvOrYaml("AI_ASSISTANT_API_KEY")),
    // the provider's API endpoint, for an AI gateway or a proxy in front of
    // it (any provider). Required for openai-compatible (OpenRouter, vLLM,
    // a Pangolin AI Gateway resource...).
    base_url: z.url().optional(),
    // whether the user approves each change the assistant makes:
    // "always": every change waits for Approve/Deny;
    // "user_choice": the same, but a user can choose to allow all changes
    //   from then on (kept in their browser, and turned off from the chat);
    // "never": the assistant makes changes without asking
    approvals: z
        .enum(AI_ASSISTANT_APPROVAL_MODES)
        .optional()
        .default("user_choice"),
    // suggested questions in an empty chat, picked for the page the user is on
    suggestions: z.boolean().optional().default(true),
    // look only: the assistant can't change anything, for every user
    read_only: z.boolean().optional().default(false),
    // search docs.pangolin.net from the assistant
    docs_tools: z.boolean().optional().default(true),
    docs_mcp_url: z.url().optional().default("https://docs.pangolin.net/mcp"),
    // Pangolin Cloud only: the website's MCP server (pricing, plan features,
    // articles); ignored on self-hosted editions
    website_mcp_url: z.url().optional().default("https://pangolin.net/mcp"),
    // model and tool steps in one answer
    max_steps: z.int().positive().optional().default(20),
    rate_limit_per_minute: z.int().positive().optional().default(10)
});

export function refineAiAssistantConfig<
    T extends z.ZodType<{ provider: string; base_url?: string }>
>(schema: T) {
    return schema.refine(
        (data) => data.provider !== "openai-compatible" || !!data.base_url,
        {
            message:
                "ai_assistant.base_url is required when provider is openai-compatible",
            path: ["base_url"]
        }
    );
}

export type AiAssistantConfig = z.output<typeof aiAssistantConfigSchema>;

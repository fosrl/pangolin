import type { LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AiAssistantConfig } from "./configSchema";

let cached: { cfg: AiAssistantConfig; model: LanguageModel } | null = null;

/**
 * The model the assistant answers with. `base_url` replaces the provider's
 * API endpoint for every provider, so the requests can go through an AI
 * gateway or proxy.
 */
export function getAiAssistantModel(cfg: AiAssistantConfig): LanguageModel {
    if (cached?.cfg === cfg) return cached.model;

    const apiKey = cfg.api_key;
    const baseURL = cfg.base_url;
    let model: LanguageModel;
    switch (cfg.provider) {
        case "anthropic":
            model = createAnthropic({ apiKey, baseURL })(cfg.model);
            break;
        case "openai":
            model = createOpenAI({ apiKey, baseURL })(cfg.model);
            break;
        case "google":
            model = createGoogleGenerativeAI({ apiKey, baseURL })(cfg.model);
            break;
        case "openai-compatible":
            model = createOpenAICompatible({
                name: "custom",
                baseURL: baseURL!,
                apiKey
            }).chatModel(cfg.model);
            break;
    }

    cached = { cfg, model };
    return model;
}

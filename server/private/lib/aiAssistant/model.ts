/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import type { LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { build } from "@server/build";
import { privateConfig } from "#private/lib/config";

export type AiAssistantConfig = NonNullable<
    ReturnType<typeof privateConfig.getRawPrivateConfig>["ai_assistant"]
>;

/**
 * The assistant's settings from the `ai_assistant` section of the private
 * config file, or `null` when the assistant is off (not SaaS, section left
 * out, or `enabled: false`).
 */
export function getAiAssistantConfig(): AiAssistantConfig | null {
    if (build !== "saas") return null;
    const cfg = privateConfig.getRawPrivateConfig().ai_assistant;
    return cfg?.enabled ? cfg : null;
}

let cached: { cfg: AiAssistantConfig; model: LanguageModel } | null = null;

export function getAiAssistantModel(cfg: AiAssistantConfig): LanguageModel {
    if (cached?.cfg === cfg) return cached.model;

    const apiKey = cfg.api_key;
    let model: LanguageModel;
    switch (cfg.provider) {
        case "anthropic":
            model = createAnthropic({ apiKey })(cfg.model);
            break;
        case "openai":
            model = createOpenAI({ apiKey })(cfg.model);
            break;
        case "google":
            model = createGoogleGenerativeAI({ apiKey })(cfg.model);
            break;
        case "openai-compatible":
            model = createOpenAICompatible({
                name: "custom",
                baseURL: cfg.base_url!,
                apiKey
            }).chatModel(cfg.model);
            break;
    }

    cached = { cfg, model };
    return model;
}

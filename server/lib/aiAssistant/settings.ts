import config from "@server/lib/config";
import type { AiAssistantConfig } from "./configSchema";

/**
 * The assistant's settings, or null when it's off: the `ai_agent`
 * section of config.yml left out or `enabled: false`. The same on every
 * build, Pangolin Cloud included.
 */
export function getAiAssistantConfig(): AiAssistantConfig | null {
    const cfg = config.getRawConfig().ai_agent;
    return cfg?.enabled ? cfg : null;
}

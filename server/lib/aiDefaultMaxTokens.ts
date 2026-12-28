import {
    aiModelCatalog,
    getCatalogProviderForType,
    type AiModelCatalogEntry
} from "@server/lib/aiModelCatalog";
import type { AiProviderType } from "@server/lib/aiProviderDefaults";

// Some provider formats (Anthropic Messages, and Claude on Bedrock Invoke and
// Vertex rawPredict) require max_tokens, but OpenAI and Gemini clients
// usually leave it out. When a translated request has none, the gateway
// fills one in, in this order:
//   1. the default set on the provider's model row (an administrator's choice)
//   2. the model's output limit from the provider's catalog; for
//      non-streaming requests, at most `nonStreamingCap`, since a very long
//      non-streaming generation holds the connection open for many minutes
//   3. `fallback`, for models the catalog doesn't know

function modelKeysToTry(modelId: string): string[] {
    const keys = [modelId];
    const slash = modelId.indexOf("/");
    if (slash !== -1 && slash < modelId.length - 1) {
        keys.push(modelId.slice(slash + 1));
    }
    return keys;
}

function smallestOutput(entries: AiModelCatalogEntry[]): number | null {
    let smallest: number | null = null;
    for (const entry of entries) {
        const output = entry.limits.output;
        if (output != null && output > 0) {
            smallest = smallest == null ? output : Math.min(smallest, output);
        }
    }
    return smallest;
}

/** Catalog entries for a model on a provider, trying `vendor/model` too. */
function catalogEntriesFor(
    providerType: AiProviderType,
    providerNiceId: string | null,
    modelId: string
): AiModelCatalogEntry[] {
    const catalogProvider = getCatalogProviderForType(providerType);
    for (const key of modelKeysToTry(modelId)) {
        let entries: AiModelCatalogEntry[];
        if (providerType === "custom") {
            const entry = aiModelCatalog.getCustom(providerNiceId, key);
            entries = entry ? [entry] : [];
        } else if (catalogProvider) {
            const entry = aiModelCatalog.get(catalogProvider, key);
            entries = entry ? [entry] : [];
        } else {
            entries = aiModelCatalog.listByKey(key);
        }
        if (entries.length > 0) return entries;
    }
    return [];
}

/**
 * Whether the catalog says the model takes a reasoning setting. Null when
 * the catalog doesn't know (no entry, or no data for the flag); for
 * aggregators, true when any catalog says so.
 */
export function catalogReasoningFlag(
    providerType: AiProviderType,
    providerNiceId: string | null,
    modelId: string
): boolean | null {
    let flag: boolean | null = null;
    for (const entry of catalogEntriesFor(
        providerType,
        providerNiceId,
        modelId
    )) {
        const value = entry.capabilities.reasoning;
        if (value === true) return true;
        if (value === false) flag = false;
    }
    return flag;
}

/**
 * The model's output limit from the provider's own catalog. Aggregators have
 * no catalog of their own, so they use the smallest limit any catalog lists
 * for the model. Null when the catalog doesn't know the model.
 */
export function catalogOutputLimit(
    providerType: AiProviderType,
    providerNiceId: string | null,
    modelId: string
): number | null {
    return smallestOutput(
        catalogEntriesFor(providerType, providerNiceId, modelId)
    );
}

export function resolveDefaultMaxTokens(args: {
    modelDefault: number | null;
    catalogLimit: number | null;
    stream: boolean;
    fallback: number;
    nonStreamingCap: number;
}): number {
    if (args.modelDefault != null && args.modelDefault > 0) {
        return args.modelDefault;
    }
    if (args.catalogLimit != null && args.catalogLimit > 0) {
        return args.stream
            ? args.catalogLimit
            : Math.min(args.catalogLimit, args.nonStreamingCap);
    }
    return args.fallback;
}

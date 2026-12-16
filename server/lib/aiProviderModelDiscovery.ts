import { joinUpstreamUrl } from "@server/lib/aiCapabilities";
import { aiGatewayUpstreamFetch } from "@server/lib/aiGatewayUpstreamFetch";
import logger from "@server/logger";
import { decrypt } from "@server/lib/crypto";
import {
    applyAiProviderAuthHeaders,
    applyAiProviderCustomHeaders,
    authTypeRequiresApiKey,
    type AiProviderAuthType
} from "@server/lib/aiProviderDefaults";

/**
 * How long a provider's discovered model list is reused before the upstream is
 * asked again. A model listing is called by every client that starts up, so
 * the upstream must not be hit once per request.
 */
export const MODEL_DISCOVERY_TTL_MS = 5 * 60 * 1000;

/**
 * Failures are cached too, but briefly: an inference host that just woke up
 * should not stay invisible for a full TTL.
 */
export const MODEL_DISCOVERY_FAILURE_TTL_MS = 30 * 1000;

export const MODEL_DISCOVERY_TIMEOUT_MS = 5000;

/**
 * The subset of an `aiProviders` row this module needs. Providers without a
 * catalog of their own (`custom` and the aggregators) have no model ids to
 * expand a wildcard allow against, so an administrator can opt in to asking
 * the provider's own `/v1/models` instead.
 */
export type DiscoverableProvider = {
    providerId: number;
    upstreamUrl: string | null;
    apiKey: string | null;
    authType: string;
    headers: string | null;
    routingMode: string;
    skipTlsVerification: boolean;
    discoverModels: boolean;
    updatedAt: number;
};

type CacheEntry = {
    fingerprint: string;
    expiresAt: number;
    models: Promise<string[]>;
};

const cache = new Map<number, CacheEntry>();

/**
 * Everything that changes what the upstream would answer. `updatedAt` moves on
 * every provider edit, so changing the URL, key or headers re-fetches.
 */
function providerFingerprint(provider: DiscoverableProvider): string {
    return [
        provider.upstreamUrl,
        provider.authType,
        provider.headers,
        provider.skipTlsVerification,
        provider.updatedAt
    ].join("\0");
}

function readModelId(entry: unknown): string | null {
    if (typeof entry === "string") {
        return entry.trim() || null;
    }
    if (entry == null || typeof entry !== "object") {
        return null;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.id === "string") {
        return record.id.trim() || null;
    }
    if (typeof record.name === "string") {
        // Gemini lists `models/gemini-…`; generateContent takes it without the
        // prefix, which is the id an allow entry has to match.
        return record.name.replace(/^models\//, "").trim() || null;
    }
    return null;
}

/**
 * Reads model ids out of a model listing. OpenAI and Anthropic answer
 * `{ data: [{ id }] }`, Gemini answers `{ models: [{ name }] }`, and a few
 * OpenAI-compatible servers answer a bare array - all three are accepted so a
 * custom endpoint does not have to match one vendor exactly.
 */
export function parseUpstreamModelIds(payload: unknown): string[] {
    const lists: unknown[] = [];
    if (Array.isArray(payload)) {
        lists.push(payload);
    } else if (payload != null && typeof payload === "object") {
        const record = payload as Record<string, unknown>;
        lists.push(record.data, record.models);
    }

    const ids = new Set<string>();
    for (const list of lists) {
        if (!Array.isArray(list)) {
            continue;
        }
        for (const entry of list) {
            const id = readModelId(entry);
            if (id) {
                ids.add(id);
            }
        }
    }

    return [...ids].sort((a, b) => a.localeCompare(b));
}

async function fetchUpstreamModelIds(
    provider: DiscoverableProvider,
    secret: string
): Promise<string[]> {
    if (!provider.upstreamUrl) {
        return [];
    }

    const headers: Record<string, string> = { accept: "application/json" };
    applyAiProviderCustomHeaders(headers, provider.headers, secret);

    const authType = provider.authType as AiProviderAuthType;
    let apiKey: string | null = null;
    if (authTypeRequiresApiKey(authType)) {
        if (!provider.apiKey) {
            throw new Error(`authType ${authType} requires an API key`);
        }
        apiKey = decrypt(provider.apiKey, secret);
    }
    applyAiProviderAuthHeaders(headers, authType, apiKey);

    const url = joinUpstreamUrl(provider.upstreamUrl, "/v1/models");
    const res = await aiGatewayUpstreamFetch(url, {
        method: "GET",
        headers,
        skipTlsVerification: provider.skipTlsVerification,
        signal: AbortSignal.timeout(MODEL_DISCOVERY_TIMEOUT_MS)
    });

    if (!res.ok) {
        logger.warn(
            `AI provider ${provider.providerId} model discovery failed: ${url} returned ${res.status}`
        );
        return [];
    }

    return parseUpstreamModelIds(await res.json());
}

/**
 * Model ids the provider's upstream endpoint reports, or an empty list when
 * discovery is off, the provider routes through site targets, or the call
 * fails. Never rejects: a listing endpoint that cannot reach the upstream is
 * normal (the host sleeps) and must not fail the request.
 */
export async function discoverProviderModels(
    provider: DiscoverableProvider,
    secret: string
): Promise<string[]> {
    if (!provider.discoverModels || provider.routingMode === "target") {
        return [];
    }

    const fingerprint = providerFingerprint(provider);
    const now = Date.now();
    const cached = cache.get(provider.providerId);
    if (
        cached &&
        cached.fingerprint === fingerprint &&
        cached.expiresAt > now
    ) {
        return cached.models;
    }

    // Store the promise before awaiting it so concurrent listings share one
    // upstream call instead of starting one each.
    const models = fetchUpstreamModelIds(provider, secret).catch((error) => {
        logger.warn(
            `AI provider ${provider.providerId} model discovery failed: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return [];
    });

    const entry: CacheEntry = {
        fingerprint,
        expiresAt: now + MODEL_DISCOVERY_TTL_MS,
        models
    };
    cache.set(provider.providerId, entry);

    void models.then((ids) => {
        if (ids.length === 0 && cache.get(provider.providerId) === entry) {
            entry.expiresAt = Date.now() + MODEL_DISCOVERY_FAILURE_TTL_MS;
        }
    });

    return models;
}

/**
 * Discovery for a set of attached providers, keyed by provider id. Providers
 * with discovery off are skipped without a lookup.
 */
export async function discoverModelsForProviders(
    providers: DiscoverableProvider[],
    secret: string
): Promise<Map<number, string[]>> {
    const discovered = await Promise.all(
        providers
            .filter((provider) => provider.discoverModels)
            .map(
                async (provider) =>
                    [
                        provider.providerId,
                        await discoverProviderModels(provider, secret)
                    ] as const
            )
    );

    return new Map(discovered);
}

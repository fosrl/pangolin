import type { Request } from "express";
import type { AiProvider } from "@server/db";
import config from "@server/lib/config";
import { decrypt } from "@server/lib/crypto";
import {
    applyAiProviderAuthHeaders,
    applyAiProviderCustomHeaders,
    authTypeRequiresApiKey,
    type AiProviderAuthType
} from "@server/lib/aiProviderDefaults";
import {
    applyAiProviderCloudAuth,
    isCloudAuthType
} from "@server/lib/aiProviderCloudAuth";
import { joinUpstreamUrl } from "@server/lib/aiCapabilities";
import {
    AI_GATEWAY_CLIENT_IP_HEADER,
    AI_GATEWAY_RESOURCE_TYPE_HEADER,
    AI_GATEWAY_TRUST_HEADER
} from "@server/lib/aiGatewayTrust";
import { guardedFetch } from "@server/lib/guardedFetch";
import {
    applyRequestUserHeaders,
    type RequestUser
} from "@server/routers/aiGateway/requestUser";
import {
    getProviderTargets,
    pickTarget,
    PANGOLIN_DEST_HEADER,
    PANGOLIN_HOST_HEADER
} from "@server/routers/aiGateway/targetRouting";
import { gerbilRouterFetch } from "@server/lib/exitNodes/gerbilRouter";
import logger from "@server/logger";

// The single place gateway requests go upstream, for both routing modes
// (direct `url` and site `target`) and for both passthrough and translated
// requests.

const SKIP_HEADERS = new Set([
    "p-host",
    "host",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    // never hand the caller's dashboard session to the upstream
    "cookie",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "accept-encoding",
    AI_GATEWAY_TRUST_HEADER.toLowerCase(),
    AI_GATEWAY_RESOURCE_TYPE_HEADER.toLowerCase(),
    AI_GATEWAY_CLIENT_IP_HEADER.toLowerCase()
]);

// Headers that belong to the client's API format. When the request is
// translated into another format they mean nothing to the provider (or mean
// something else), so they are not forwarded.
const FORMAT_HEADER_PREFIXES = [
    "anthropic-",
    "openai-",
    "x-stainless-",
    "x-goog-",
    "x-amz-",
    "x-amzn-"
];
const FORMAT_HEADERS = new Set(["content-type", "accept"]);

/** Client headers safe to forward upstream. */
export function forwardableHeaders(
    req: Request,
    opts: { translated: boolean }
): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (SKIP_HEADERS.has(lower) || value === undefined) {
            continue;
        }
        if (
            opts.translated &&
            (FORMAT_HEADERS.has(lower) ||
                FORMAT_HEADER_PREFIXES.some((p) => lower.startsWith(p)))
        ) {
            continue;
        }
        headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    return headers;
}

export class UpstreamConfigError extends Error {
    constructor(
        message: string,
        readonly status: number = 500
    ) {
        super(message);
        this.name = "UpstreamConfigError";
    }
}

/** The provider's decrypted credential, or null when its auth type has none. */
export function providerCredential(provider: AiProvider): string | null {
    const authType = provider.authType as AiProviderAuthType;
    if (!authTypeRequiresApiKey(authType)) {
        return null;
    }
    if (!provider.apiKey) {
        throw new UpstreamConfigError("AI provider has no API key configured");
    }
    return decrypt(provider.apiKey, config.getRawConfig().server.secret!);
}

export type UpstreamCall = {
    response: globalThis.Response;
    url: string;
};

/**
 * Sends a request to the provider: to its upstream URL, or through a site
 * target's gerbil for target routing. `path` is the provider path (with
 * query) appended to the upstream URL. Adds provider auth, custom headers and
 * the requesting user's identity headers to `headers`.
 */
export async function callUpstream(args: {
    provider: AiProvider;
    path: string;
    headers: Record<string, string>;
    body: string;
    requestUser: RequestUser | null;
    signal: AbortSignal;
}): Promise<UpstreamCall> {
    const { provider, path, body, requestUser, signal } = args;
    const headers = args.headers;
    const authType = provider.authType as AiProviderAuthType;
    const credential = providerCredential(provider);
    const secret = config.getRawConfig().server.secret!;

    applyAiProviderCustomHeaders(headers, provider.headers, secret);
    applyAiProviderAuthHeaders(
        headers,
        authType,
        isCloudAuthType(authType) ? null : credential
    );
    applyRequestUserHeaders(headers, requestUser);

    if (provider.type === "custom" && provider.routingMode === "target") {
        const targets = await getProviderTargets(provider.providerId);
        if (targets.length === 0) {
            throw new UpstreamConfigError(
                "AI provider has no reachable site targets configured"
            );
        }
        const target = pickTarget(provider.providerId, targets);
        const routerPath = `/router${path.startsWith("/") ? path : `/${path}`}`;
        const url =
            target.gerbil.kind === "reachableAt"
                ? `${target.gerbil.baseUrl.replace(/\/+$/, "")}${routerPath}`
                : `https://${target.gerbil.endpoint}${routerPath} (exit node ${target.gerbil.exitNodeId})`;
        headers[PANGOLIN_DEST_HEADER] = target.destination;
        headers[PANGOLIN_HOST_HEADER] = target.hostHeader;
        if (isCloudAuthType(authType) && credential) {
            // Sign for the real destination, not gerbil's address.
            await applyAiProviderCloudAuth(authType, credential, {
                method: "POST",
                url: `${target.destination}${path}`,
                headers,
                body
            });
        }
        logger.debug("AI gateway target-routed request", {
            providerId: provider.providerId,
            targetId: target.targetId,
            destination: target.destination,
            url
        });
        const init = { method: "POST", headers, body, signal };
        const response =
            target.gerbil.kind === "reachableAt"
                ? await fetch(url, init)
                : await gerbilRouterFetch(
                      secret,
                      target.gerbil,
                      routerPath,
                      init
                  );
        return { response, url };
    }

    if (!provider.upstreamUrl) {
        throw new UpstreamConfigError(
            "AI provider has no upstream URL configured"
        );
    }
    const url = joinUpstreamUrl(provider.upstreamUrl, path);
    if (isCloudAuthType(authType) && credential) {
        await applyAiProviderCloudAuth(authType, credential, {
            method: "POST",
            url,
            headers,
            body
        });
    }
    logger.debug("AI gateway upstream request", {
        providerId: provider.providerId,
        url,
        skipTlsVerification: provider.skipTlsVerification
    });
    const response = await guardedFetch(url, {
        method: "POST",
        headers,
        body,
        skipTlsVerification: provider.skipTlsVerification,
        signal
    });
    return { response, url };
}

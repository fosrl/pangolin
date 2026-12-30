import { randomUUID } from "crypto";
import { Request, Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
    AiBudget,
    AiProvider,
    aiModels,
    aiProviders,
    clients,
    db,
    exitNodes,
    resourceAiModels,
    resourceAiProviders,
    resources,
    siteResourceAiModels,
    siteResourceAiProviders,
    siteResources,
    userOrgs,
    users
} from "@server/db";
import config from "@server/lib/config";
import { AiProviderType } from "@server/lib/aiProviderDefaults";
import {
    AI_CAPABILITY_DEFS,
    parseCapabilities,
    providerHasCapability,
    type AiCapability
} from "@server/lib/aiCapabilities";
import {
    isTranslatableClientCapability,
    pickUpstreamCapability
} from "@app/lib/aiTranslationSupport";
import {
    catalogOutputLimit,
    catalogReasoningFlag,
    resolveDefaultMaxTokens
} from "@server/lib/aiDefaultMaxTokens";
import { resolveVertexProjectLocation } from "@server/lib/aiProviderCloudAuth";
import { chatNeedsResponsesBridge } from "@server/lib/aiTranslation/openAiResponsesBridge";
import {
    createStreamTranslator,
    translateRequest,
    translateResponseBody,
    TranslationError,
    upstreamErrorKind,
    upstreamErrorMessage,
    type TranslatedRequest
} from "@server/lib/aiTranslation/translate";
import {
    callUpstream,
    forwardableHeaders,
    providerCredential,
    UpstreamConfigError
} from "@server/routers/aiGateway/upstream";
import type { RequestUser } from "@server/routers/aiGateway/requestUser";
import { rewritePathModel } from "@server/lib/aiGatewayPaths";
import {
    buildAiCapabilityErrorBody,
    type AiCapabilityErrorKind
} from "@server/lib/aiGatewayAuthError";
import {
    SESSION_COOKIE_NAME,
    validateSessionToken
} from "@server/auth/sessions/app";
import { getUserOrgRoles } from "@server/lib/userOrgRoles";
import { isIpInCidr } from "@server/lib/ip";
import { localCache } from "@server/lib/cache";
import {
    AI_GATEWAY_TRUST_HEADER,
    AI_GATEWAY_RESOURCE_TYPE_HEADER,
    AI_GATEWAY_CLIENT_IP_HEADER,
    isAiGatewayTrustHeaderValid,
    getAiGatewayResourceType,
    type AiGatewayResourceType
} from "@server/lib/aiGatewayTrust";
import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import {
    resolveEffectiveLists,
    type AccessMode,
    type ModelListType
} from "@server/lib/aiInferenceResource";
import {
    compareModelKeySpecificity,
    isAllowedByLists,
    mostSpecificMatchingAllow
} from "@server/lib/aiModelKeyMatch";
import {
    catalogOwnershipScore,
    keepBestScored,
    providerClassRank
} from "@server/lib/aiProviderSelection";
import { getModelPricing, calculateAiCost } from "@server/lib/aiModelPricing";
import {
    applyUsageToBudgetCache,
    checkBudgets,
    recordUsage
} from "@server/lib/aiBudgetEnforcement";
import {
    extractUsage,
    estimateUsage,
    isUsageEmpty,
    needsStreamUsageInjection,
    withStreamUsageOption,
    extractResponseModel,
    emptyUsage,
    type AiUsage
} from "@server/lib/aiUsageExtraction";
import {
    getRelayedUpstreamHeaders,
    streamAiGatewayResponse
} from "@server/routers/aiGateway/streamAiGatewayResponse";
import { logAiSession } from "#dynamic/routers/aiGateway/logAiSession";
import { applyGatewayGuardrails } from "#dynamic/lib/aiGovernance/gatewayGuardrails";
import { canUserAccessSiteResource } from "@server/auth/canUserAccessSiteResource";
import { isMachineClientGrantedSiteResource } from "./machineClientAccess";

const EXIT_NODE_RANGES_CACHE_KEY = "aiGateway:exitNodeRanges";
const EXIT_NODE_RANGES_TTL_SEC = 6000;
const CLIENT_BY_IP_TTL_SEC = 30;
const REQUEST_USER_TTL_SEC = 30;

type CachedClient = { clientId: number; userId: string | null } | null;

async function getExitNodeRanges(): Promise<string[]> {
    const cached = localCache.get<string[]>(EXIT_NODE_RANGES_CACHE_KEY);
    if (cached) {
        return cached;
    }

    const rows = await db
        .select({ address: exitNodes.address })
        .from(exitNodes);
    const ranges = rows.map((r) => r.address);

    localCache.set(
        EXIT_NODE_RANGES_CACHE_KEY,
        ranges,
        EXIT_NODE_RANGES_TTL_SEC
    );
    return ranges;
}

async function findClientByIp(ip: string): Promise<CachedClient> {
    const cacheKey = `aiGateway:clientByIp:${ip}`;
    const cached = localCache.get<CachedClient>(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    const [client] = await db
        .select({ clientId: clients.clientId, userId: clients.userId })
        .from(clients)
        .where(
            eq(
                clients.exitNodeSubnet,
                `${ip}/${config.getRawConfig().gerbil.site_block_size}`
            )
        )
        .limit(1);

    const result: CachedClient = client || null;
    localCache.set(cacheKey, result, CLIENT_BY_IP_TTL_SEC);
    return result;
}

export type ProviderAttachment = {
    provider: AiProvider;
    accessMode: AccessMode;
};

type ResourceModelPattern = {
    providerId: number;
    modelKey: string;
    listType: ModelListType;
    enabled: boolean;
};

export type ProviderPatternLists = {
    allows: string[];
    blocks: string[];
};

export type ResolvedTarget = {
    resourceId: number | null;
    siteResourceId: number | null;
    orgId: string | null;
    allowAiTranslation: boolean;
    attachments: ProviderAttachment[];
    resourceListsByProvider: Map<number, ProviderPatternLists>;
};

type ProviderSelection =
    | {
          ok: true;
          provider: AiProvider;
          // The provider format to send: the client's own when the provider
          // speaks it, else the one the request is translated into.
          upstreamCapability: AiCapability;
          // Model id to send upstream (the model's alias, if it has one).
          upstreamModel: string;
          // The matched model row's default max_tokens, if it sets one.
          modelDefaultMaxTokens: number | null;
      }
    | {
          ok: false;
          status: number;
          kind: AiCapabilityErrorKind;
          message: string;
      };

export {
    applyRequestUserHeaders,
    type RequestUser
} from "@server/routers/aiGateway/requestUser";

// Identity resolved for a gateway request: the app/session or virtual-API-key
// user (if any) plus the virtual API key that authenticated the request (if
// any) - a manual virtual API key with no associated user has a
// virtualApiKeyId but no user.
//
// machineClientId is set when a private (site-resource) request came from a
// machine client (a client with no owning user). It has no user to attribute
// the request to, but it can still be granted the site resource.
export type RequestIdentity = {
    user: RequestUser | null;
    virtualApiKeyId: string | null;
    machineClientId?: number | null;
};

async function buildRequestUser(
    userId: string,
    orgId: string | null
): Promise<RequestUser | null> {
    const cacheKey = `aiGateway:requestUser:${userId}:${orgId || ""}`;
    const cached = localCache.get<RequestUser | null>(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    const [user] = await db
        .select()
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1);

    if (!user) {
        localCache.set(cacheKey, null, REQUEST_USER_TTL_SEC);
        return null;
    }

    const orgRoles = orgId ? await getUserOrgRoles(user.userId, orgId) : [];

    const requestUser: RequestUser = {
        userId: user.userId,
        username: user.username,
        email: user.email,
        name: user.name,
        role: orgRoles.map((r) => r.roleName).join(", ") || null,
        roleIds: orgRoles.map((r) => r.roleId)
    };

    localCache.set(cacheKey, requestUser, REQUEST_USER_TTL_SEC);
    return requestUser;
}

async function resolveRequestUser(
    req: Request,
    resourceId: number | null,
    orgId: string | null,
    resourceType: AiGatewayResourceType | null
): Promise<RequestIdentity> {
    // Public inference: identity comes from Badger via Remote-* only when the
    // Traefik trust header proves the request passed verify-session (VAK).
    if (isAiGatewayTrustHeaderValid(req.headers as Record<string, string>)) {
        const remoteHeaders = config.getRawConfig().server.remote_headers;
        const virtualApiKeyId =
            getRequestHeader(req, remoteHeaders.virtual_api_key_id) || null;
        const userId = getRequestHeader(req, remoteHeaders.user_id);

        if (userId) {
            const username =
                getRequestHeader(req, remoteHeaders.user) || userId;
            const email = getRequestHeader(req, remoteHeaders.email);
            const name = getRequestHeader(req, remoteHeaders.name);
            const role = getRequestHeader(req, remoteHeaders.role);
            const orgRoles = orgId ? await getUserOrgRoles(userId, orgId) : [];

            return {
                user: {
                    userId,
                    username,
                    email: email || null,
                    name: name || null,
                    role:
                        role ||
                        orgRoles.map((r) => r.roleName).join(", ") ||
                        null,
                    roleIds: orgRoles.map((r) => r.roleId)
                },
                virtualApiKeyId
            };
        }

        // Trusted request with no associated user (manual key without
        // userId) - still attribute usage to the virtual API key itself.
        if (resourceId != null) {
            return { user: null, virtualApiKeyId };
        }
    }

    // Public inference must come through Badger; do not authorize via app session.
    if (resourceId != null) {
        return { user: null, virtualApiKeyId: null };
    }

    const sessionToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (sessionToken) {
        const { session, user } = await validateSessionToken(sessionToken);
        if (session && user) {
            return {
                user: await buildRequestUser(user.userId, orgId),
                virtualApiKeyId: null
            };
        }
    }

    // TODO: MAKE SURE THIS CAN NOT BE SPOOFED AND CAN BE TRUSTED AS AN INTERNAL ADDRESS FROM A NODE

    // Only siteResources are reached over a client's exit-node tunnel, so
    // only they can be attributed to a user by IP. Public resources must be
    // authenticated via Badger above; the trust middleware stamps this
    // header per-router so we don't need to re-derive it from resourceId.
    if (resourceType !== "site-resource") {
        return { user: null, virtualApiKeyId: null };
    }

    // Prefer the dedicated header Badger stamps at the Traefik hop (opt-in
    // via server.enable_ai_gateway_client_ip_header) over req.ip, since an
    // intermediary proxy between Traefik and this gateway may overwrite
    // X-Forwarded-For/X-Real-Ip rather than appending to them, corrupting
    // what req.ip resolves to.
    // The header is only meaningful when Badger overwrites it at the Traefik
    // hop; otherwise a client could send any IP and be attributed to
    // another user.
    const clientIpHeaderTrusted =
        config.getRawConfig().server.enable_ai_gateway_client_ip_header &&
        isAiGatewayTrustHeaderValid(req.headers as Record<string, string>);
    const ip =
        (clientIpHeaderTrusted
            ? getRequestHeader(req, AI_GATEWAY_CLIENT_IP_HEADER)
            : undefined) || req.ip;
    if (!ip) {
        return { user: null, virtualApiKeyId: null };
    }

    logger.debug(`AI gateway request from IP ${ip} (site-resource)`);

    const exitNodeRanges = await getExitNodeRanges();
    const inExitNodeRange = exitNodeRanges.some((range) =>
        isIpInCidr(ip, range)
    );
    if (!inExitNodeRange) {
        return { user: null, virtualApiKeyId: null };
    }

    const client = await findClientByIp(ip);
    if (!client) {
        return { user: null, virtualApiKeyId: null };
    }
    if (!client.userId) {
        return {
            user: null,
            virtualApiKeyId: null,
            machineClientId: client.clientId
        };
    }

    return {
        user: await buildRequestUser(client.userId, orgId),
        virtualApiKeyId: null
    };
}

async function isGrantedSiteResource(
    userId: string,
    orgId: string,
    siteResourceId: number,
    roleIds: number[]
): Promise<boolean> {
    const [membership] = await db
        .select({ userId: userOrgs.userId })
        .from(userOrgs)
        .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId)))
        .limit(1);
    if (!membership) {
        return false;
    }
    return canUserAccessSiteResource({
        userId,
        resourceId: siteResourceId,
        roleIds
    });
}

function getRequestHeader(req: Request, name: string): string | undefined {
    const raw = req.headers[name.toLowerCase()];
    if (Array.isArray(raw)) {
        return raw[0];
    }
    return raw;
}

// Which table a host is looked up in depends on which Traefik router the
// request came through, per the trust middleware's resource-type header -
// falls back to checking both (public preferred on overlap) only when that
// header is absent, e.g. a request that reached the gateway outside Traefik.
export async function resolveTarget(
    host: string,
    resourceType: AiGatewayResourceType | null
): Promise<ResolvedTarget | null> {
    if (resourceType === "resource") {
        return resolveResourceTarget(host);
    }
    if (resourceType === "site-resource") {
        return resolveSiteResourceTarget(host);
    }

    const [resourceTarget, siteResourceTarget] = await Promise.all([
        resolveResourceTarget(host),
        resolveSiteResourceTarget(host)
    ]);
    return resourceTarget ?? siteResourceTarget;
}

async function resolveResourceTarget(
    host: string
): Promise<ResolvedTarget | null> {
    const [resourceRow] = await db
        .select({
            resourceId: resources.resourceId,
            orgId: resources.orgId,
            allowAiTranslation: resources.allowAiTranslation
        })
        .from(resources)
        .where(
            and(
                eq(resources.fullDomain, host),
                eq(resources.mode, "inference"),
                eq(resources.enabled, true)
            )
        )
        .limit(1);

    if (resourceRow) {
        const [attachmentRows, resourcePatterns] = await Promise.all([
            db
                .select({
                    provider: aiProviders,
                    accessMode: resourceAiProviders.accessMode
                })
                .from(resourceAiProviders)
                .innerJoin(
                    aiProviders,
                    eq(resourceAiProviders.providerId, aiProviders.providerId)
                )
                .where(
                    and(
                        eq(
                            resourceAiProviders.resourceId,
                            resourceRow.resourceId
                        ),
                        eq(aiProviders.enabled, true),
                        eq(resourceAiProviders.enabled, true)
                    )
                ),
            db
                .select({
                    providerId: aiModels.providerId,
                    modelKey: aiModels.modelKey,
                    listType: resourceAiModels.listType,
                    enabled: aiModels.enabled
                })
                .from(resourceAiModels)
                .innerJoin(
                    aiModels,
                    eq(resourceAiModels.modelId, aiModels.modelId)
                )
                .where(eq(resourceAiModels.resourceId, resourceRow.resourceId))
        ]);

        return {
            resourceId: resourceRow.resourceId,
            siteResourceId: null,
            orgId: resourceRow.orgId,
            allowAiTranslation: resourceRow.allowAiTranslation,
            attachments: attachmentRows.map((a) => ({
                provider: a.provider,
                accessMode: a.accessMode
            })),
            resourceListsByProvider: groupPatternsByProvider(resourcePatterns)
        };
    }

    return null;
}

async function resolveSiteResourceTarget(
    host: string
): Promise<ResolvedTarget | null> {
    const [siteResourceRow] = await db
        .select({
            siteResourceId: siteResources.siteResourceId,
            orgId: siteResources.orgId,
            allowAiTranslation: siteResources.allowAiTranslation
        })
        .from(siteResources)
        .where(
            and(
                eq(siteResources.fullDomain, host),
                eq(siteResources.mode, "inference"),
                eq(siteResources.enabled, true)
            )
        )
        .limit(1);

    if (siteResourceRow) {
        const [attachmentRows, resourcePatterns] = await Promise.all([
            db
                .select({
                    provider: aiProviders,
                    accessMode: siteResourceAiProviders.accessMode
                })
                .from(siteResourceAiProviders)
                .innerJoin(
                    aiProviders,
                    eq(
                        siteResourceAiProviders.providerId,
                        aiProviders.providerId
                    )
                )
                .where(
                    and(
                        eq(
                            siteResourceAiProviders.siteResourceId,
                            siteResourceRow.siteResourceId
                        ),
                        eq(aiProviders.enabled, true),
                        eq(siteResourceAiProviders.enabled, true)
                    )
                ),
            db
                .select({
                    providerId: aiModels.providerId,
                    modelKey: aiModels.modelKey,
                    listType: siteResourceAiModels.listType,
                    enabled: aiModels.enabled
                })
                .from(siteResourceAiModels)
                .innerJoin(
                    aiModels,
                    eq(siteResourceAiModels.modelId, aiModels.modelId)
                )
                .where(
                    eq(
                        siteResourceAiModels.siteResourceId,
                        siteResourceRow.siteResourceId
                    )
                )
        ]);

        return {
            resourceId: null,
            siteResourceId: siteResourceRow.siteResourceId,
            orgId: siteResourceRow.orgId,
            allowAiTranslation: siteResourceRow.allowAiTranslation,
            attachments: attachmentRows.map((a) => ({
                provider: a.provider,
                accessMode: a.accessMode
            })),
            resourceListsByProvider: groupPatternsByProvider(resourcePatterns)
        };
    }

    return null;
}

function groupPatternsByProvider(
    patterns: ResourceModelPattern[]
): Map<number, ProviderPatternLists> {
    const byProvider = new Map<number, ProviderPatternLists>();
    for (const pattern of patterns) {
        if (!pattern.enabled) {
            continue;
        }
        let lists = byProvider.get(pattern.providerId);
        if (!lists) {
            lists = { allows: [], blocks: [] };
            byProvider.set(pattern.providerId, lists);
        }
        if (pattern.listType === "allow") {
            lists.allows.push(pattern.modelKey);
        } else {
            lists.blocks.push(pattern.modelKey);
        }
    }
    return byProvider;
}

export function upstreamCapabilityFor(
    provider: AiProvider,
    capability: AiCapability,
    allowTranslation: boolean,
    model: string | undefined
): AiCapability | null {
    if (providerHasCapability(provider.capabilities, capability)) {
        return capability;
    }
    if (!allowTranslation || !isTranslatableClientCapability(capability)) {
        return null;
    }
    return pickUpstreamCapability(
        capability,
        parseCapabilities(provider.capabilities),
        model ?? null
    );
}

async function selectProvider(
    attachments: ProviderAttachment[],
    resourceListsByProvider: Map<number, ProviderPatternLists>,
    requestedModel: string | undefined,
    capability: AiCapability,
    allowTranslation: boolean
): Promise<ProviderSelection> {
    if (!requestedModel) {
        return {
            ok: false,
            status: HttpCode.FORBIDDEN,
            kind: "invalid_request",
            message: "A model must be specified for this resource"
        };
    }

    const attachmentByProviderId = new Map(
        attachments.map((a) => [a.provider.providerId, a])
    );
    const providerIds = [...attachmentByProviderId.keys()];
    if (providerIds.length === 0) {
        return {
            ok: false,
            status: HttpCode.FORBIDDEN,
            kind: "permission",
            message: `Model "${requestedModel}" is not permitted on this resource`
        };
    }

    const providerModels = await db
        .select({
            providerId: aiModels.providerId,
            modelKey: aiModels.modelKey,
            upstreamModelKey: aiModels.upstreamModelKey,
            defaultMaxTokens: aiModels.defaultMaxTokens,
            listType: aiModels.listType,
            enabled: aiModels.enabled
        })
        .from(aiModels)
        .where(inArray(aiModels.providerId, providerIds));

    const allowsByProvider = new Map<number, string[]>();
    const blocksByProvider = new Map<number, string[]>();
    const aliasesByProvider = new Map<number, Map<string, string>>();
    const maxTokensByProvider = new Map<number, Map<string, number>>();
    for (const model of providerModels) {
        if (!model.enabled) {
            continue;
        }
        if (model.listType === "allow" && model.defaultMaxTokens) {
            let defaults = maxTokensByProvider.get(model.providerId);
            if (!defaults) {
                defaults = new Map();
                maxTokensByProvider.set(model.providerId, defaults);
            }
            defaults.set(model.modelKey, model.defaultMaxTokens);
        }
        if (model.listType === "allow" && model.upstreamModelKey) {
            let aliases = aliasesByProvider.get(model.providerId);
            if (!aliases) {
                aliases = new Map();
                aliasesByProvider.set(model.providerId, aliases);
            }
            aliases.set(model.modelKey, model.upstreamModelKey);
        }
        const targetMap =
            model.listType === "allow" ? allowsByProvider : blocksByProvider;
        const existing = targetMap.get(model.providerId) ?? [];
        existing.push(model.modelKey);
        targetMap.set(model.providerId, existing);
    }

    type ModelCandidate = {
        provider: AiProvider;
        modelKey: string;
        upstreamCapability: AiCapability;
        upstreamModel: string;
        modelDefaultMaxTokens: number | null;
    };

    const candidates: ModelCandidate[] = [];
    for (const [providerId, attachment] of attachmentByProviderId) {
        const upstreamModel =
            aliasesByProvider.get(providerId)?.get(requestedModel) ??
            requestedModel;
        const upstreamCapability = upstreamCapabilityFor(
            attachment.provider,
            capability,
            allowTranslation,
            upstreamModel
        );
        if (!upstreamCapability) {
            continue;
        }
        const resourceLists = resourceListsByProvider.get(providerId);
        const { allows, blocks } = resolveEffectiveLists({
            accessMode: attachment.accessMode,
            providerAllows: allowsByProvider.get(providerId) ?? [],
            providerBlocks: blocksByProvider.get(providerId) ?? [],
            resourceAllows: resourceLists?.allows ?? [],
            resourceBlocks: resourceLists?.blocks ?? []
        });

        if (!isAllowedByLists(requestedModel, allows, blocks)) {
            continue;
        }
        const matchingAllow = mostSpecificMatchingAllow(requestedModel, allows);
        if (!matchingAllow) {
            continue;
        }
        candidates.push({
            provider: attachment.provider,
            modelKey: matchingAllow,
            upstreamCapability,
            upstreamModel,
            modelDefaultMaxTokens:
                maxTokensByProvider.get(providerId)?.get(matchingAllow) ?? null
        });
    }

    if (candidates.length === 0) {
        return {
            ok: false,
            status: HttpCode.FORBIDDEN,
            kind: "permission",
            message: `Model "${requestedModel}" is not permitted on this resource`
        };
    }

    // 1) Prefer the most specific allow pattern that matched the request.
    candidates.sort((a, b) =>
        compareModelKeySpecificity(a.modelKey, b.modelKey)
    );
    const bestSpecificity = candidates[0].modelKey;
    let remaining = candidates.filter(
        (c) => compareModelKeySpecificity(c.modelKey, bestSpecificity) === 0
    );

    // 2) Prefer providers whose catalog owns this model id. Aggregators only
    // score when the model is known somewhere in the catalog.
    remaining = keepBestScored(remaining, (c) =>
        catalogOwnershipScore(c.provider.type as AiProviderType, requestedModel)
    );

    // 3) Prefer providers that speak the client's format natively over
    // ones reached through translation.
    remaining = keepBestScored(remaining, (c) =>
        c.upstreamCapability === capability ? 1 : 0
    );

    // 4) Prefer native typed providers over aggregators over custom.
    remaining = keepBestScored(remaining, (c) =>
        providerClassRank(c.provider.type as AiProviderType)
    );

    const uniqueProviders = new Map<number, ModelCandidate>();
    for (const candidate of remaining) {
        uniqueProviders.set(candidate.provider.providerId, candidate);
    }

    if (uniqueProviders.size === 1) {
        const winner = [...uniqueProviders.values()][0];
        return {
            ok: true,
            provider: winner.provider,
            upstreamCapability: winner.upstreamCapability,
            upstreamModel: winner.upstreamModel,
            modelDefaultMaxTokens: winner.modelDefaultMaxTokens
        };
    }

    return {
        ok: false,
        status: HttpCode.FORBIDDEN,
        kind: "permission",
        message: `Model "${requestedModel}" is ambiguous across multiple AI providers on this resource. Ask your administrator to configure a more specific allow pattern for this model.`
    };
}

// Extracts usage/cost from a completed AI gateway request, records it for
// budget enforcement, and logs the aggregated prompt/response for session
// replay. Shared by both the direct-upstream path (below) and the
// "custom"/target routing-mode path (targetRouting.ts) so both get identical
// usage/cost tracking and session logging instead of only the direct-upstream
// path having it.
// Requests with usage but no price are recorded at zero cost; say so once
// an hour per provider and model, so missing catalog prices get noticed.
const UNPRICED_WARN_INTERVAL_MS = 60 * 60 * 1000;
const unpricedWarnedAt = new Map<string, number>();

function warnUnpriced(provider: AiProvider, model: string | undefined) {
    const key = `${provider.providerId}\0${model ?? ""}`;
    const now = Date.now();
    const last = unpricedWarnedAt.get(key);
    if (last !== undefined && now - last < UNPRICED_WARN_INTERVAL_MS) return;
    unpricedWarnedAt.set(key, now);
    logger.warn(
        "AI gateway request has usage but no price; recording zero cost. Add the model to the model catalog to track its cost.",
        {
            providerId: provider.providerId,
            providerType: provider.type,
            model
        }
    );
}

export function recordAiGatewayCompletion(args: {
    capability: AiCapability;
    upstreamCapability?: AiCapability | null;
    // Model id sent to the provider, when an alias changed it.
    upstreamModel?: string;
    provider: AiProvider;
    requestedModel: string | undefined;
    requestBody: unknown;
    responseText: string;
    isStream: boolean;
    statusCode: number;
    headers: Headers;
    orgId: string | null;
    resourceId: number | null;
    siteResourceId: number | null;
    requestUserId: string | null;
    virtualApiKeyId: string | null;
    budgets: AiBudget[];
}): void {
    const {
        capability,
        provider,
        requestedModel,
        requestBody,
        responseText,
        isStream,
        statusCode,
        headers,
        orgId,
        resourceId,
        siteResourceId,
        requestUserId,
        virtualApiKeyId,
        budgets
    } = args;
    const upstreamCapability = args.upstreamCapability ?? null;
    // Usage is read in the format the provider answered in.
    const usageCapability = upstreamCapability ?? capability;

    // A non-2xx status means the upstream provider rejected the request
    // (bad auth, invalid request, rate limit, 5xx, etc.) before ever running
    // the model - no tokens were actually billed, so don't estimate usage
    // off the error body text or price/charge it. We still record a
    // zeroed-out row below (rather than skipping it) so request-count
    // dashboards built on aiUsageRecords keep counting every attempt.
    const upstreamSucceeded = statusCode >= 200 && statusCode < 300;

    let usage: AiUsage;
    let model: string | undefined;
    let pricing: ReturnType<typeof getModelPricing> = null;
    let cost: ReturnType<typeof calculateAiCost> = null;

    if (upstreamSucceeded) {
        usage =
            extractUsage(usageCapability, responseText, isStream, headers) ??
            emptyUsage();
        if (isUsageEmpty(usage)) {
            usage = estimateUsage(
                JSON.stringify(requestBody ?? ""),
                responseText
            );
        }

        // Price by the model the provider says answered; else the model id
        // sent to it (an alias's target); else the one the client asked for.
        const candidates = [
            extractResponseModel(responseText),
            args.upstreamModel,
            requestedModel
        ].filter((m): m is string => !!m);
        model = candidates[0];
        for (const candidate of new Set(candidates)) {
            pricing = getModelPricing(
                provider.type as AiProviderType,
                candidate,
                provider.niceId
            );
            if (pricing) {
                model = candidate;
                break;
            }
        }
        cost = calculateAiCost(pricing, usage);
        if (!pricing && !isUsageEmpty(usage)) {
            warnUnpriced(provider, model);
        }
    } else {
        usage = emptyUsage();
        model = requestedModel;
    }

    // Shared by the usage record and the session log so the two can be
    // joined later to show token/cost usage alongside the transcript -
    // generated up front since neither buffered insert's row id is known
    // until its next batch flush.
    const sessionId = randomUUID();

    logger.info("AI gateway request usage", {
        capability,
        upstreamCapability,
        providerId: provider.providerId,
        providerType: provider.type,
        model,
        statusCode,
        estimated: usage.estimated,
        promptTokens: usage.promptTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        completionTokens: usage.completionTokens,
        reasoningTokens: usage.reasoningTokens,
        pricingApproximate: pricing?.approximate ?? null,
        totalCostUsd: cost?.totalCost ?? null
    });

    if (orgId) {
        void recordUsage({
            orgId,
            providerId: provider.providerId,
            resourceId,
            siteResourceId,
            userId: requestUserId,
            virtualApiKeyId,
            requestedModel: model ?? "unknown",
            usage,
            costUsd: cost?.totalCost ?? null,
            sessionId
        });

        if (budgets.length > 0) {
            void applyUsageToBudgetCache(budgets, {
                usd: cost?.totalCost ?? 0,
                tokens:
                    usage.promptTokens +
                    usage.cacheReadTokens +
                    usage.cacheWriteTokens +
                    usage.completionTokens +
                    usage.reasoningTokens
            });
        }
    }

    logAiSession({
        sessionId,
        capability,
        upstreamCapability,
        provider,
        requestedModel,
        requestBody,
        responseText,
        isStream,
        statusCode,
        orgId,
        resourceId,
        siteResourceId,
        requestUserId,
        virtualApiKeyId
    });
}

// Traefik always sets p-host to the resource's domain, since Host may be
// pinned to the gateway's own host. Shared with the model-discovery endpoint so both resolve
// the inference resource off the same hostname.
export function resolveGatewayHost(req: Request): string {
    return (
        (req.headers["p-host"] as string | undefined) ||
        req.headers.host ||
        ""
    ).split(":")[0];
}

export async function handleAiGatewayProxy(
    req: Request,
    res: Response,
    capability: AiCapability
): Promise<any> {
    try {
        const def = AI_CAPABILITY_DEFS[capability];

        const host = resolveGatewayHost(req);
        if (!host) {
            return res
                .status(HttpCode.BAD_REQUEST)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "invalid_request",
                        "Missing Host header",
                        HttpCode.BAD_REQUEST
                    )
                );
        }

        const resourceType = getAiGatewayResourceType(
            req.headers as Record<string, string>
        );
        const target = await resolveTarget(host, resourceType);
        if (!target) {
            return res
                .status(HttpCode.NOT_FOUND)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "not_found",
                        "No inference resource found for this host",
                        HttpCode.NOT_FOUND
                    )
                );
        }

        const {
            attachments,
            resourceListsByProvider,
            resourceId,
            siteResourceId,
            orgId
        } = target;

        // Every request must come through Traefik, which stamps the trust
        // header on both the public inference router (after Badger
        // verify-session) and the site-resource router. Without it the
        // resource type, client IP and identity headers are unverified.
        if (
            !isAiGatewayTrustHeaderValid(req.headers as Record<string, string>)
        ) {
            return res
                .status(HttpCode.UNAUTHORIZED)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "authentication",
                        "Request must be authenticated via the inference resource",
                        HttpCode.UNAUTHORIZED
                    )
                );
        }

        if (attachments.length === 0) {
            return res
                .status(HttpCode.FORBIDDEN)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "permission",
                        "No AI providers configured for this resource",
                        HttpCode.FORBIDDEN
                    )
                );
        }

        const requestedModel = def.extractModel(req);
        const allowTranslation = target.allowAiTranslation;

        const capableAttachments = attachments.filter(
            (a) =>
                upstreamCapabilityFor(
                    a.provider,
                    capability,
                    allowTranslation,
                    requestedModel
                ) != null
        );

        if (capableAttachments.length === 0) {
            return res
                .status(HttpCode.FORBIDDEN)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "permission",
                        `No AI provider on this resource supports ${capability}`,
                        HttpCode.FORBIDDEN
                    )
                );
        }

        const [identity, selection] = await Promise.all([
            resolveRequestUser(req, resourceId, orgId, resourceType),
            selectProvider(
                capableAttachments,
                resourceListsByProvider,
                requestedModel,
                capability,
                allowTranslation
            )
        ]);
        const requestUser = identity.user;

        // A private (site-resource) gateway spends the owning org's provider
        // keys, so only members, or machine clients, granted that site
        // resource may use it. This also stops clients of other orgs on a
        // shared exit node.
        if (siteResourceId != null) {
            let allowed = false;
            if (orgId != null) {
                if (requestUser != null) {
                    allowed = await isGrantedSiteResource(
                        requestUser.userId,
                        orgId,
                        siteResourceId,
                        requestUser.roleIds ?? []
                    );
                } else if (identity.machineClientId != null) {
                    allowed = await isMachineClientGrantedSiteResource({
                        clientId: identity.machineClientId,
                        orgId,
                        siteResourceId
                    });
                }
            }
            if (!allowed) {
                return res
                    .status(HttpCode.FORBIDDEN)
                    .json(
                        buildAiCapabilityErrorBody(
                            capability,
                            "permission",
                            "You do not have access to this inference resource",
                            HttpCode.FORBIDDEN
                        )
                    );
            }
        }

        if (requestUser) {
            logger.debug(
                `AI gateway request from user ${requestUser.userId} (${requestUser.username})`
            );
        }

        if (!selection.ok) {
            return res
                .status(selection.status)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        selection.kind,
                        selection.message,
                        selection.status
                    )
                );
        }

        const { provider, upstreamModel, modelDefaultMaxTokens } = selection;
        let upstreamCapability = selection.upstreamCapability;
        // Newer OpenAI models reject function tools with reasoning on Chat
        // Completions; send those requests to the provider's Responses API
        // (as LiteLLM does). This fixes a native request the provider would
        // refuse, so it doesn't depend on the resource's translation setting.
        if (
            capability === "openai_chat" &&
            upstreamCapability === "openai_chat" &&
            providerHasCapability(provider.capabilities, "openai_responses") &&
            chatNeedsResponsesBridge(upstreamModel, req.body)
        ) {
            upstreamCapability = "openai_responses";
        }

        let appliedBudgets: AiBudget[] = [];
        if (orgId) {
            const budgetCheck = await checkBudgets({
                orgId,
                providerId: provider.providerId,
                requestedModel: requestedModel!,
                resourceId,
                siteResourceId,
                roleIds: requestUser?.roleIds ?? [],
                requestUserId: requestUser?.userId ?? null,
                virtualApiKeyId: identity.virtualApiKeyId
            });
            appliedBudgets = budgetCheck.budgets;

            if (budgetCheck.blocked) {
                logger.warn("AI gateway request blocked by budget", {
                    budgetId: budgetCheck.blockingBudget?.budgetId,
                    orgId,
                    providerId: provider.providerId,
                    requestedModel,
                    resourceId,
                    siteResourceId,
                    userId: requestUser?.userId ?? null
                });
                return res
                    .status(HttpCode.TOO_MANY_REQUESTS)
                    .json(
                        buildAiCapabilityErrorBody(
                            capability,
                            "rate_limit",
                            "AI usage budget exceeded for this request",
                            HttpCode.TOO_MANY_REQUESTS
                        )
                    );
            }

            // Redacts matches in req.body, so everything after this (the
            // provider, translation, the session log) sees the redacted text.
            const { blockedBy } = await applyGatewayGuardrails(
                {
                    orgId,
                    providerId: provider.providerId,
                    requestedModel: requestedModel!,
                    resourceId,
                    siteResourceId,
                    roleIds: requestUser?.roleIds ?? [],
                    userId: requestUser?.userId ?? null,
                    machineClientId: identity.machineClientId ?? null,
                    virtualApiKeyId: identity.virtualApiKeyId,
                    host
                },
                capability,
                req.body
            );
            if (blockedBy.length > 0) {
                logger.info("AI gateway request blocked by guardrails", {
                    rules: blockedBy,
                    orgId,
                    providerId: provider.providerId,
                    requestedModel,
                    resourceId,
                    siteResourceId,
                    userId: requestUser?.userId ?? null
                });
                return res
                    .status(HttpCode.BAD_REQUEST)
                    .json(
                        buildAiCapabilityErrorBody(
                            capability,
                            "guardrail",
                            `This request was blocked by your organization's AI policy (${blockedBy.join(", ")}).`,
                            HttpCode.BAD_REQUEST
                        )
                    );
            }
        }

        const call: GatewayCall = {
            req,
            res,
            capability,
            provider,
            requestedModel: requestedModel!,
            upstreamModel,
            modelDefaultMaxTokens,
            requestUser,
            orgId,
            resourceId,
            siteResourceId,
            virtualApiKeyId: identity.virtualApiKeyId,
            budgets: appliedBudgets
        };

        if (upstreamCapability === capability) {
            return await proxyPassthrough(call);
        }
        return await proxyTranslated(call, upstreamCapability);
    } catch (error) {
        logger.error(error);
        if (res.headersSent) {
            if (!res.writableEnded) res.end();
            return;
        }
        if (error instanceof UpstreamConfigError) {
            return res
                .status(error.status)
                .json(
                    buildAiCapabilityErrorBody(
                        capability,
                        "internal",
                        error.message,
                        error.status
                    )
                );
        }
        return res
            .status(HttpCode.INTERNAL_SERVER_ERROR)
            .json(
                buildAiCapabilityErrorBody(
                    capability,
                    "internal",
                    "Failed to proxy inference request",
                    HttpCode.INTERNAL_SERVER_ERROR
                )
            );
    }
}

type GatewayCall = {
    req: Request;
    res: Response;
    capability: AiCapability;
    provider: AiProvider;
    requestedModel: string;
    upstreamModel: string;
    modelDefaultMaxTokens: number | null;
    requestUser: RequestUser | null;
    orgId: string | null;
    resourceId: number | null;
    siteResourceId: number | null;
    virtualApiKeyId: string | null;
    budgets: AiBudget[];
};

function requestPath(req: Request): string {
    const raw = req.originalUrl || req.url || req.path;
    return raw.startsWith("/") ? raw : `/${raw}`;
}

function abortOnClientClose(res: Response) {
    const abortController = new AbortController();
    const onClientClose = () => {
        if (!res.writableEnded) {
            abortController.abort();
        }
    };
    res.on("close", onClientClose);
    return { abortController, onClientClose };
}

// max_tokens for provider formats that require it, when the client sent none.
function defaultMaxTokensFor(call: GatewayCall): number {
    const gatewayConfig = config.getRawConfig().ai.gateway;
    const stream = AI_CAPABILITY_DEFS[call.capability].isStreaming(
        call.req,
        ""
    );
    return resolveDefaultMaxTokens({
        modelDefault: call.modelDefaultMaxTokens,
        catalogLimit: catalogOutputLimit(
            call.provider.type as AiProviderType,
            call.provider.niceId,
            call.upstreamModel
        ),
        stream,
        fallback: gatewayConfig.default_max_tokens,
        nonStreamingCap: gatewayConfig.non_streaming_max_tokens_cap
    });
}

/** The client's request sent to a provider that speaks its format. */
async function proxyPassthrough(call: GatewayCall): Promise<void> {
    const { req, res, capability, provider } = call;
    const def = AI_CAPABILITY_DEFS[capability];

    let path = requestPath(req);
    let requestBody = req.body;
    if (call.upstreamModel !== call.requestedModel) {
        if (typeof requestBody?.model === "string") {
            requestBody = { ...requestBody, model: call.upstreamModel };
        } else {
            path = rewritePathModel(
                path,
                call.requestedModel,
                call.upstreamModel
            );
        }
    }

    // OpenAI's Chat Completions API only reports usage in a streaming
    // response when asked to via stream_options.include_usage - inject
    // it ourselves when the caller didn't, so we can still track cost,
    // and strip the extra frame it adds back out of what we forward.
    const injectedUsageOurselves = needsStreamUsageInjection(
        capability,
        requestBody
    );
    const outboundBody = injectedUsageOurselves
        ? withStreamUsageOption(requestBody)
        : requestBody;

    const { abortController, onClientClose } = abortOnClientClose(res);
    let upstreamRes: globalThis.Response;
    try {
        ({ response: upstreamRes } = await callUpstream({
            provider,
            path,
            headers: forwardableHeaders(req, { translated: false }),
            body: JSON.stringify(outboundBody),
            requestUser: call.requestUser,
            signal: abortController.signal
        }));
    } catch (fetchError) {
        res.off("close", onClientClose);
        if (abortController.signal.aborted) {
            // Client already disconnected; nothing left to respond to.
            return;
        }
        if (fetchError instanceof UpstreamConfigError) {
            throw fetchError;
        }
        logger.error({
            message: "AI gateway upstream fetch failed",
            providerId: provider.providerId,
            error: fetchError,
            cause:
                fetchError instanceof Error
                    ? (fetchError as Error & { cause?: unknown }).cause
                    : undefined
        });
        res.status(HttpCode.BAD_GATEWAY).json(
            buildAiCapabilityErrorBody(
                capability,
                "internal",
                "Failed to reach AI provider",
                HttpCode.BAD_GATEWAY
            )
        );
        return;
    }

    const isStream = def.isStreaming(
        req,
        upstreamRes.headers.get("content-type") || ""
    );

    const { fullText, aborted } = await streamAiGatewayResponse({
        res,
        upstreamRes,
        isStream,
        injectedUsageOurselves,
        abortController,
        onClientClose
    });

    if (!aborted) {
        recordAiGatewayCompletion({
            capability,
            provider,
            requestedModel: call.requestedModel,
            upstreamModel: call.upstreamModel,
            requestBody: outboundBody,
            responseText: fullText,
            isStream,
            statusCode: upstreamRes.status,
            headers: upstreamRes.headers,
            orgId: call.orgId,
            resourceId: call.resourceId,
            siteResourceId: call.siteResourceId,
            requestUserId: call.requestUser?.userId ?? null,
            virtualApiKeyId: call.virtualApiKeyId,
            budgets: call.budgets
        });
    }
}

function translationErrorResponse(
    res: Response,
    capability: AiCapability,
    error: TranslationError
) {
    return res
        .status(error.status)
        .json(
            buildAiCapabilityErrorBody(
                capability,
                error.kind,
                error.message,
                error.status
            )
        );
}

/**
 * The client's request translated into a format the provider speaks, and
 * the provider's answer translated back into the client's format.
 */
async function proxyTranslated(
    call: GatewayCall,
    upstreamCapability: AiCapability
): Promise<void> {
    const { req, res, capability, provider } = call;
    const clientPath = requestPath(req);

    let vertex: { project: string; location: string } | undefined;
    if (
        upstreamCapability === "google_raw_predict" ||
        upstreamCapability === "google_generate_content"
    ) {
        const credential =
            provider.authType === "google-service-account"
                ? providerCredential(provider)
                : null;
        vertex =
            resolveVertexProjectLocation(
                provider.upstreamUrl ?? "",
                credential
            ) ?? undefined;
    }

    let translated: TranslatedRequest;
    try {
        translated = translateRequest({
            clientCapability: capability,
            upstreamCapability,
            input: {
                body: req.body,
                params: (req.params ?? {}) as Record<string, string>,
                path: clientPath,
                headers: req.headers
            },
            ctx: {
                upstreamModel: call.upstreamModel,
                providerType: provider.type,
                defaultMaxTokens: defaultMaxTokensFor(call),
                vertex,
                modelCapabilities: {
                    reasoning: catalogReasoningFlag(
                        provider.type as AiProviderType,
                        provider.niceId,
                        call.upstreamModel
                    )
                }
            },
            dropUnsupportedParams: provider.dropUnsupportedParams,
            anthropicBetas: config.getRawConfig().ai.gateway.anthropic_betas
        });
    } catch (error) {
        if (error instanceof TranslationError) {
            return void translationErrorResponse(res, capability, error);
        }
        throw error;
    }
    const { rendered, jsonToolName, dropped } = translated;

    const headers = forwardableHeaders(req, { translated: true });
    headers["content-type"] = "application/json";
    Object.assign(headers, rendered.headers);
    const outboundBody = rendered.body;

    logger.debug("AI gateway translated request", {
        clientCapability: capability,
        upstreamCapability,
        providerId: provider.providerId,
        path: rendered.path,
        dropped
    });

    const { abortController, onClientClose } = abortOnClientClose(res);
    let upstreamRes: globalThis.Response;
    try {
        ({ response: upstreamRes } = await callUpstream({
            provider,
            path: rendered.path,
            headers,
            body: JSON.stringify(outboundBody),
            requestUser: call.requestUser,
            signal: abortController.signal
        }));
    } catch (fetchError) {
        res.off("close", onClientClose);
        if (abortController.signal.aborted) {
            return;
        }
        if (fetchError instanceof UpstreamConfigError) {
            throw fetchError;
        }
        logger.error({
            message: "AI gateway upstream fetch failed",
            providerId: provider.providerId,
            error: fetchError,
            cause:
                fetchError instanceof Error
                    ? (fetchError as Error & { cause?: unknown }).cause
                    : undefined
        });
        res.status(HttpCode.BAD_GATEWAY).json(
            buildAiCapabilityErrorBody(
                capability,
                "internal",
                "Failed to reach AI provider",
                HttpCode.BAD_GATEWAY
            )
        );
        return;
    }

    for (const [name, value] of getRelayedUpstreamHeaders(
        upstreamRes.headers
    )) {
        res.setHeader(name, value);
    }
    res.setHeader(
        "x-pangolin-translated",
        `${capability}->${upstreamCapability}`
    );
    if (dropped.length > 0) {
        res.setHeader("x-pangolin-dropped-params", dropped.join(","));
    }

    const record = (responseText: string, statusCode: number) =>
        recordAiGatewayCompletion({
            capability,
            upstreamCapability,
            provider,
            requestedModel: call.requestedModel,
            upstreamModel: call.upstreamModel,
            requestBody: outboundBody,
            responseText,
            isStream: translated.stream,
            statusCode,
            headers: upstreamRes.headers,
            orgId: call.orgId,
            resourceId: call.resourceId,
            siteResourceId: call.siteResourceId,
            requestUserId: call.requestUser?.userId ?? null,
            virtualApiKeyId: call.virtualApiKeyId,
            budgets: call.budgets
        });

    const responseCtx = {
        requestedModel: call.requestedModel,
        includeUsage: translated.includeUsage,
        clientPath
    };

    // Provider errors come back in the client's error format, same status.
    if (!upstreamRes.ok) {
        res.off("close", onClientClose);
        const text = await upstreamRes.text().catch(() => "");
        const message = upstreamErrorMessage(upstreamRes.status, text);
        res.status(upstreamRes.status).json(
            buildAiCapabilityErrorBody(
                capability,
                upstreamErrorKind(upstreamRes.status),
                message,
                upstreamRes.status
            )
        );
        record(text, upstreamRes.status);
        return;
    }

    if (translated.stream && upstreamRes.body) {
        const translator = createStreamTranslator({
            clientCapability: capability,
            upstreamCapability,
            ctx: responseCtx,
            jsonToolName
        });
        res.status(HttpCode.OK);
        res.setHeader("Content-Type", translator.contentType);
        res.setHeader("Cache-Control", "no-cache");
        res.flushHeaders();

        const reader = upstreamRes.body.getReader();
        const textDecoder = new TextDecoder();
        let rawText = "";
        try {
            while (!abortController.signal.aborted) {
                const { done, value } = await reader.read();
                if (done) break;
                rawText += textDecoder.decode(value, { stream: true });
                for (const piece of translator.push(value)) {
                    res.write(piece);
                }
            }
            if (!abortController.signal.aborted) {
                for (const piece of translator.end()) {
                    res.write(piece);
                }
            }
        } finally {
            await reader.cancel().catch(() => {});
            res.off("close", onClientClose);
        }
        if (!res.writableEnded) {
            res.end();
        }
        if (!abortController.signal.aborted) {
            record(rawText, upstreamRes.status);
        }
        return;
    }

    res.off("close", onClientClose);
    const text = await upstreamRes.text();
    let body: unknown;
    try {
        body = translateResponseBody({
            clientCapability: capability,
            upstreamCapability,
            upstreamBody: JSON.parse(text),
            ctx: responseCtx,
            jsonToolName
        });
    } catch (error) {
        logger.error({
            message: "AI gateway could not translate provider response",
            clientCapability: capability,
            upstreamCapability,
            error
        });
        res.status(HttpCode.BAD_GATEWAY).json(
            buildAiCapabilityErrorBody(
                capability,
                "internal",
                "The AI provider returned a response the gateway could not translate",
                HttpCode.BAD_GATEWAY
            )
        );
        record(text, upstreamRes.status);
        return;
    }
    res.status(upstreamRes.status).json(body);
    record(text, upstreamRes.status);
}

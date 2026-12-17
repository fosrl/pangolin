import { and, eq } from "drizzle-orm";
import { db, exitNodes, sites, targetHealthCheck, targets } from "@server/db";
import config from "@server/lib/config";
import {
    chooseGerbilRoute,
    type GerbilRoute
} from "@server/lib/exitNodes/gerbilRouter";
import { localCache } from "@server/lib/cache";

// Site targets of "custom" / "target" routing-mode AI providers. The gateway
// reaches them through the target site's gerbil sidecar: gerbil's /router/*
// endpoint forwards the request (untouched body, same path minus the /router
// prefix, all headers besides PANGOLIN_DEST_HEADER and PANGOLIN_HOST_HEADER)
// over the WireGuard tunnel to the destination named in PANGOLIN_DEST_HEADER,
// sending PANGOLIN_HOST_HEADER as the Host header. See upstream.ts.

// Short TTL: long enough to spare the DB on a burst of requests, short
// enough that target/site changes (added, removed, exit node moved) show up
// almost immediately without needing explicit cache invalidation.
const PROVIDER_TARGETS_TTL_SEC = 7;

// Header gerbil reads to know which scheme://host:port (reachable over the
// WireGuard network) to rewrite an incoming /router/* request to. Must
// match gerbil's `pangolinDestHeader` constant.
export const PANGOLIN_DEST_HEADER = "p-dest-header";

// Header gerbil reads for the Host header value to send to the destination,
// when it should differ from PANGOLIN_DEST_HEADER (the target's configured
// ip rather than the WireGuard routing address). Must match gerbil's
// `pangolinHostHeader` constant.
export const PANGOLIN_HOST_HEADER = "p-dest-host-header";

export type ResolvedProviderTarget = {
    targetId: number;
    // "<scheme>://<site exitNodeSubnet host>:<internalPort>", passed to
    // gerbil as the destination to proxy the request to over the WireGuard
    // tunnel.
    destination: string;
    // The target's configured ip, passed to gerbil as the Host header to
    // send to the destination (which may differ from the WireGuard routing
    // address above, e.g. for vhost-based targets).
    hostHeader: string;
    // How to reach the gerbil of the target's site's exit node, chosen per
    // node by chooseGerbilRoute.
    gerbil: GerbilRoute;
};

async function fetchProviderTargets(
    providerId: number
): Promise<ResolvedProviderTarget[]> {
    const rows = await db
        .select({
            targetId: targets.targetId,
            ip: targets.ip,
            internalPort: targets.internalPort,
            port: targets.port,
            method: targets.method,
            exitNodeSubnet: sites.exitNodeSubnet,
            exitNodeId: exitNodes.exitNodeId,
            endpoint: exitNodes.endpoint,
            reachableAt: exitNodes.reachableAt,
            exitNodeType: exitNodes.type,
            hcHealth: targetHealthCheck.hcHealth
        })
        .from(targets)
        .innerJoin(sites, eq(targets.siteId, sites.siteId))
        .innerJoin(exitNodes, eq(sites.exitNodeId, exitNodes.exitNodeId))
        .leftJoin(
            targetHealthCheck,
            eq(targetHealthCheck.targetId, targets.targetId)
        )
        .where(
            and(eq(targets.providerId, providerId), eq(targets.enabled, true))
        );

    const routeMode = config.getRawConfig().gerbil.ai_router_via_endpoint;

    const resolved: ResolvedProviderTarget[] = [];
    for (const row of rows) {
        // Sites not yet connected to an exit node (no subnet assigned) can't
        // be routed to.
        if (!row.exitNodeSubnet) {
            continue;
        }
        // Per node: its private http reachableAt or its public endpoint,
        // depending on gerbil.ai_router_via_endpoint.
        const gerbil = chooseGerbilRoute(row, routeMode);
        if (!gerbil) {
            continue;
        }
        // Sites connected to a remote exit node aren't reachable via a
        // gerbil sidecar's /router/* proxy - only "gerbil" type exit nodes
        // run that endpoint.
        if (row.exitNodeType !== "gerbil") {
            continue;
        }
        // A target with an active health check that's currently failing is
        // taken out of rotation. No health check (null) or "unknown" (check
        // hasn't run yet / hcEnabled is off) still routes normally, matching
        // the convention in getTraefikConfig.ts's target selection.
        if (row.hcHealth === "unhealthy") {
            continue;
        }
        const host = row.exitNodeSubnet.split("/")[0];
        const port = row.internalPort ?? row.port;
        const scheme = row.method?.toLowerCase() ?? "https";
        resolved.push({
            targetId: row.targetId,
            destination: `${scheme}://${host}:${port}`,
            hostHeader: row.ip,
            gerbil
        });
    }

    return resolved;
}

export async function getProviderTargets(
    providerId: number
): Promise<ResolvedProviderTarget[]> {
    const cacheKey = `aiGateway:providerTargets:${providerId}`;
    const cached = localCache.get<ResolvedProviderTarget[]>(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    const resolved = await fetchProviderTargets(providerId);
    localCache.set(cacheKey, resolved, PROVIDER_TARGETS_TTL_SEC);
    return resolved;
}

// Round-robin cursor per provider. Process-local and unpersisted - fine
// since it only needs to spread load across targets, not guarantee a
// perfectly even distribution across restarts or multiple server instances.
const roundRobinCursors = new Map<number, number>();

export function pickTarget(
    providerId: number,
    providerTargets: ResolvedProviderTarget[]
): ResolvedProviderTarget {
    const cursor = roundRobinCursors.get(providerId) ?? 0;
    roundRobinCursors.set(providerId, cursor + 1);
    return providerTargets[cursor % providerTargets.length];
}

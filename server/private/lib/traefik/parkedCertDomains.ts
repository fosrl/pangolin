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

import { regionalCache } from "#private/lib/cache";
import {
    certificates,
    db,
    exitNodeOrgs,
    exitNodes,
    primaryDb,
    resources,
    sites,
    targets
} from "@server/db";
import { and, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import { parkedResourceCondition } from "@server/lib/traefik/parkedResources";
import { hasCertificateFor, normalizeWildcardDomain } from "./certCoverage";
import {
    ALL_NODES,
    exitNodesForParkedResource,
    parkedDomainsForExitNode,
    type CloudExitNode,
    type ParkedCertPlacement,
    type ParkedResourceDns
} from "./parkedCertPlacement";

// Named apart from the earlier "traefik:parkedCertDomains" (a plain list of
// domains), so nodes on either version never read the other's format.
const CACHE_KEY = "traefik:parkedCertPlacement";
const CACHE_TTL_SECONDS = 60;

/**
 * Hosts of resources that no exit node routes yet (no enabled target on a
 * site attached to an exit node) but that already have a valid certificate,
 * each with the exit nodes that should load that certificate.
 *
 * DNS still answers for these names, so without their certificate a visitor
 * hits the node DNS picked and gets a TLS error instead of the node's 404
 * page. Only that node needs the certificate (one per region; see
 * exitNodesForParkedResource), which is all the catch-all router needs to
 * serve the page. Once a site connects, the resource is routed as usual and
 * drops off this list.
 *
 * Domains without a valid certificate are left out, since the certificate
 * monitor re-fetches every cycle for a domain it has no certificate for.
 */
export async function queryParkedCertPlacements(
    dbh: typeof db = db
): Promise<ParkedCertPlacement[]> {
    const parkedRows = await dbh
        .select({
            resourceId: resources.resourceId,
            fullDomain: resources.fullDomain,
            orgId: resources.orgId
        })
        .from(resources)
        .where(parkedResourceCondition(dbh));

    if (parkedRows.length === 0) {
        return [];
    }

    // The sites of every target of a parked resource, enabled or not, with
    // their exit nodes: what DNS answers with when one of them is online
    const siteRows = await dbh
        .select({
            resourceId: resources.resourceId,
            type: sites.type,
            exitNodeId: exitNodes.exitNodeId,
            exitNodeOnline: exitNodes.online,
            exitNodeEndpoint: exitNodes.endpoint
        })
        .from(resources)
        .innerJoin(targets, eq(targets.resourceId, resources.resourceId))
        .innerJoin(sites, eq(sites.siteId, targets.siteId))
        .leftJoin(exitNodes, eq(exitNodes.exitNodeId, sites.exitNodeId))
        .where(parkedResourceCondition(dbh));

    const remoteRows = await dbh
        .selectDistinct({ orgId: exitNodeOrgs.orgId })
        .from(exitNodeOrgs)
        .innerJoin(exitNodes, eq(exitNodes.exitNodeId, exitNodeOrgs.exitNodeId))
        .where(
            and(
                eq(exitNodes.type, "remoteExitNode"),
                eq(exitNodes.online, true)
            )
        );
    const orgsWithRemoteNode = new Set(remoteRows.map((r) => r.orgId));

    const cloudNodes: CloudExitNode[] = await dbh
        .select({
            exitNodeId: exitNodes.exitNodeId,
            region: exitNodes.region,
            online: exitNodes.online
        })
        .from(exitNodes)
        .where(eq(exitNodes.type, "gerbil"));
    // Every region with a cloud node runs a DNS server
    const regions = [
        ...new Set(
            cloudNodes
                .map((n) => n.region)
                .filter((r): r is string => r !== null)
        )
    ];

    // The names of every valid certificate, matched in code. This is a few
    // thousand short rows read in about a millisecond. Asking for only the
    // candidate names took IN lists of thousands of bound parameters, which
    // Postgres answered with a sequential scan comparing every row against
    // the whole list.
    const certs = await dbh
        .select({
            domain: certificates.domain,
            wildcard: certificates.wildcard
        })
        .from(certificates)
        .where(
            and(
                eq(certificates.status, "valid"),
                isNotNull(certificates.certFile),
                isNotNull(certificates.keyFile),
                or(
                    isNull(certificates.expiresAt),
                    gt(certificates.expiresAt, Math.floor(Date.now() / 1000))
                )
            )
        );
    const exactCerts = new Set<string>();
    const wildcardCerts = new Set<string>();
    for (const cert of certs) {
        if (cert.wildcard) {
            wildcardCerts.add(normalizeWildcardDomain(cert.domain));
        } else {
            exactCerts.add(cert.domain);
        }
    }

    const sitesByResource = new Map<number, ParkedResourceDns["sites"]>();
    for (const row of siteRows) {
        let list = sitesByResource.get(row.resourceId);
        if (!list) {
            list = [];
            sitesByResource.set(row.resourceId, list);
        }
        list.push({
            type: row.type,
            exitNodeId: row.exitNodeId,
            exitNodeOnline: row.exitNodeOnline,
            exitNodeHasEndpoint: row.exitNodeEndpoint !== null
        });
    }

    // Several resources can share a host; its certificate goes on every
    // node any of them needs it on
    const placements = new Map<string, Set<number> | typeof ALL_NODES>();
    for (const row of parkedRows) {
        const domain = row.fullDomain!;
        if (!hasCertificateFor(domain, exactCerts, wildcardCerts)) {
            continue;
        }

        const nodes = exitNodesForParkedResource(
            {
                fullDomain: domain,
                sites: sitesByResource.get(row.resourceId) ?? [],
                orgHasOnlineRemoteExitNode: orgsWithRemoteNode.has(row.orgId)
            },
            cloudNodes,
            regions
        );

        const existing = placements.get(domain);
        if (existing === ALL_NODES) continue;
        if (nodes === ALL_NODES) {
            placements.set(domain, ALL_NODES);
            continue;
        }
        const merged = existing ?? new Set<number>();
        for (const id of nodes) merged.add(id);
        placements.set(domain, merged);
    }

    const result: ParkedCertPlacement[] = [];
    for (const [domain, nodes] of placements) {
        if (nodes !== ALL_NODES && nodes.size === 0) continue;
        result.push({
            domain,
            exitNodeIds: nodes === ALL_NODES ? ALL_NODES : [...nodes]
        });
    }
    return result;
}

/**
 * The parked domains whose certificate this exit node loads. The placement
 * is the same for every node, so it is cached in the regional cache and the
 * nodes of a region share one query a minute.
 *
 * With fresh, skips the cache and reads from the primary, then refreshes the
 * cache for the rest of the region. The certificate monitor asks for this
 * after an update signal for all nodes, which can arrive right after the
 * write that put a domain on the list (a certificate issued, a target
 * removed).
 */
export async function getParkedCertDomains(
    options: { fresh?: boolean; exitNodeId?: number | null } = {}
): Promise<Set<string>> {
    let placements: ParkedCertPlacement[] | undefined;
    if (!options.fresh) {
        placements = await regionalCache.get<ParkedCertPlacement[]>(CACHE_KEY);
    }
    if (!placements) {
        placements = await queryParkedCertPlacements(
            options.fresh ? primaryDb : db
        );
        await regionalCache.set(CACHE_KEY, placements, CACHE_TTL_SECONDS);
    }
    return parkedDomainsForExitNode(placements, options.exitNodeId);
}

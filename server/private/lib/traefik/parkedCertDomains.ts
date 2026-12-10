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
import { certificates, db, resources, sites, targets } from "@server/db";
import {
    and,
    eq,
    gt,
    inArray,
    isNotNull,
    isNull,
    notExists,
    or,
    sql
} from "drizzle-orm";
import {
    certificateCandidates,
    hasCertificateFor,
    normalizeWildcardDomain
} from "./certCoverage";

const CACHE_KEY = "traefik:parkedCertDomains";
const CACHE_TTL_SECONDS = 60;

// Keeps each IN list well under the bound-parameter limits of both drivers
const QUERY_CHUNK_SIZE = 500;

// Modes whose resources Traefik serves over HTTPS on their own fullDomain
const HTTPS_RESOURCE_MODES = ["http", "vnc", "ssh", "rdp"] as const;

/**
 * Hosts of resources that no exit node routes yet (no enabled target on a
 * site attached to an exit node) but that already have a valid certificate.
 *
 * DNS still answers for these names, so without their certificate a visitor
 * hits whichever node DNS picked and gets a TLS error instead of the node's
 * 404 page. Every exit node loads them into its certificate store, which is
 * all the catch-all router needs to serve that page. Once a site connects,
 * the resource is routed as usual and drops off this list.
 *
 * Domains without a valid certificate are left out, since the certificate
 * monitor re-fetches every cycle for a domain it has no certificate for.
 */
export async function queryParkedCertDomains(): Promise<string[]> {
    const rows = await db
        .selectDistinct({ fullDomain: resources.fullDomain })
        .from(resources)
        .where(
            and(
                eq(resources.enabled, true),
                eq(resources.ssl, true),
                isNotNull(resources.fullDomain),
                isNotNull(resources.domainId),
                inArray(resources.mode, [...HTTPS_RESOURCE_MODES]),
                notExists(
                    db
                        .select({ one: sql`1` })
                        .from(targets)
                        .innerJoin(sites, eq(sites.siteId, targets.siteId))
                        .where(
                            and(
                                eq(targets.resourceId, resources.resourceId),
                                eq(targets.enabled, true),
                                isNotNull(sites.exitNodeId)
                            )
                        )
                )
            )
        );

    const domains = rows.map((row) => row.fullDomain!);
    const now = Math.floor(Date.now() / 1000);
    const exactCerts = new Set<string>();
    const wildcardCerts = new Set<string>();

    for (let i = 0; i < domains.length; i += QUERY_CHUNK_SIZE) {
        const chunk = domains
            .slice(i, i + QUERY_CHUNK_SIZE)
            .map(certificateCandidates);
        const exactNames = chunk.map((c) => c.exact);
        const wildcardNames = [...new Set(chunk.flatMap((c) => c.wildcard))];

        const certs = await db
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
                        gt(certificates.expiresAt, now)
                    ),
                    or(
                        inArray(certificates.domain, exactNames),
                        and(
                            eq(certificates.wildcard, true),
                            inArray(certificates.domain, wildcardNames)
                        )
                    )
                )
            );

        for (const cert of certs) {
            if (cert.wildcard) {
                wildcardCerts.add(normalizeWildcardDomain(cert.domain));
            } else {
                exactCerts.add(cert.domain);
            }
        }
    }

    return domains.filter((domain) =>
        hasCertificateFor(domain, exactCerts, wildcardCerts)
    );
}

/**
 * queryParkedCertDomains, cached in the regional cache. The list is the same
 * for every exit node, so the nodes of a region share one query a minute.
 */
export async function getParkedCertDomains(): Promise<Set<string>> {
    const cached = await regionalCache.get<string[]>(CACHE_KEY);
    if (cached) {
        return new Set(cached);
    }
    const domains = await queryParkedCertDomains();
    await regionalCache.set(CACHE_KEY, domains, CACHE_TTL_SECONDS);
    return new Set(domains);
}

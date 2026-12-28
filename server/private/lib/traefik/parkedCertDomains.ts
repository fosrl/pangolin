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
import { certificates, db, primaryDb, resources } from "@server/db";
import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { parkedResourceCondition } from "@server/lib/traefik/parkedResources";
import {
    certificateCandidates,
    hasCertificateFor,
    normalizeWildcardDomain
} from "./certCoverage";

const CACHE_KEY = "traefik:parkedCertDomains";
const CACHE_TTL_SECONDS = 60;
// Every exit node reads the list on every config rebuild. It holds every
// parked domain in the fleet, so keep it in this process for a while instead
// of reading it from Redis each time.
const LOCAL_TTL_SECONDS = 30;

// Keeps each IN list well under the bound-parameter limits of both drivers
const QUERY_CHUNK_SIZE = 500;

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
export async function queryParkedCertDomains(
    dbh: typeof db = db
): Promise<string[]> {
    const rows = await dbh
        .selectDistinct({ fullDomain: resources.fullDomain })
        .from(resources)
        .where(parkedResourceCondition(dbh));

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
 *
 * With fresh, skips the cache and reads from the primary, then refreshes the
 * cache for the rest of the region. The certificate monitor asks for this
 * after an update signal, which can arrive right after the write that put a
 * domain on the list (a certificate issued, a target removed).
 */
export async function getParkedCertDomains(
    options: { fresh?: boolean } = {}
): Promise<Set<string>> {
    if (!options.fresh) {
        const cached = await regionalCache.getLocalFirst<string[]>(
            CACHE_KEY,
            LOCAL_TTL_SECONDS
        );
        if (cached) {
            return new Set(cached);
        }
    }
    const domains = await queryParkedCertDomains(
        options.fresh ? primaryDb : db
    );
    await regionalCache.set(CACHE_KEY, domains, CACHE_TTL_SECONDS);
    return new Set(domains);
}

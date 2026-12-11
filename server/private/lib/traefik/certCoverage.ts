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

// Kept free of config/db imports so it can be unit tested on its own.

/**
 * Strips the leading "*." of a wildcard host or wildcard certificate domain.
 */
export function normalizeWildcardDomain(domain: string): string {
    return domain.startsWith("*.") ? domain.slice(2) : domain;
}

/**
 * The certificate domains that could cover `domain`: its own name, plus the
 * names a wildcard certificate covering it can be stored under (with or
 * without the leading "*.").
 */
export function certificateCandidates(domain: string): {
    exact: string;
    wildcard: string[];
} {
    const name = normalizeWildcardDomain(domain);
    const parents = [name];
    if (!domain.startsWith("*.")) {
        const dot = name.indexOf(".");
        if (dot > 0) {
            parents.push(name.slice(dot + 1));
        }
    }
    return {
        exact: domain,
        wildcard: parents.flatMap((p) => [p, `*.${p}`])
    };
}

/**
 * Whether `domain` has a certificate among the given valid ones, using the
 * same rules as TraefikConfigManager's local coverage check, so a domain
 * reported as covered never makes the monitor re-fetch on every cycle:
 * an exact certificate for the name, or a wildcard certificate for the name
 * itself, for `*.name`, or for the parent of a single-label subdomain.
 *
 * `wildcardCerts` holds wildcard certificate domains without the "*.".
 */
export function hasCertificateFor(
    domain: string,
    exactCerts: Set<string>,
    wildcardCerts: Set<string>
): boolean {
    if (exactCerts.has(domain)) {
        return true;
    }
    if (domain.startsWith("*.")) {
        return wildcardCerts.has(domain.slice(2));
    }
    if (wildcardCerts.has(domain)) {
        return true;
    }
    const dot = domain.indexOf(".");
    return dot > 0 && wildcardCerts.has(domain.slice(dot + 1));
}

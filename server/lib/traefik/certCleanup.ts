// Kept free of config/db imports so it can be unit tested without the
// config <-> logger import cycle that TraefikConfigManager pulls in.

import { findCoveringWildcard } from "./wildcardCoverage";

type LocalCertificateState = Map<
    string,
    { exists: boolean; wildcard: boolean | null }
>;

/**
 * An unused certificate directory is deleted once it has been unused for
 * this many monitor cycles and this long. Cycles alone aren't enough: update
 * signals run extra cycles, sometimes seconds apart, and a domain that is
 * moving between nodes or being edited would lose its certificate.
 */
export const CERT_CLEANUP_GRACE_CYCLES = 3;
export const CERT_CLEANUP_GRACE_MS = 30_000;

export type PendingDeletion = {
    // when the directory was first seen unused (ms)
    since: number;
    // cycles it has been seen unused, including the first
    cycles: number;
};

export function isCleanupGraceOver(
    pending: PendingDeletion,
    now: number
): boolean {
    return (
        pending.cycles >= CERT_CLEANUP_GRACE_CYCLES &&
        now - pending.since >= CERT_CLEANUP_GRACE_MS
    );
}

/**
 * A local certificate past its expiry is no use to Traefik (browsers reject
 * it either way), so it's treated as missing: not loaded, cleaned up when
 * unused, and fetched again if a renewed one exists.
 */
export function isLocalCertificateExpired(
    expiresAt: number | null,
    nowSeconds: number
): boolean {
    return expiresAt != null && expiresAt <= nowSeconds;
}

/**
 * The local certificate directory Traefik serves `domain` from: the
 * domain's own certificate, otherwise the wildcard covering it.
 */
export function certificateDirForDomain(
    domain: string,
    lastLocalCertificateState: LocalCertificateState
): string | null {
    if (lastLocalCertificateState.get(domain)?.exists) {
        return domain;
    }
    return findCoveringWildcard(domain, lastLocalCertificateState);
}

/**
 * Every certificate directory Traefik loads for these domains. Anything
 * else on disk is unused, including a wildcard whose subdomains all have
 * their own certificate and a parent domain's certificate nobody routes.
 */
export function certificateDirsInUse(
    domains: Iterable<string>,
    lastLocalCertificateState: LocalCertificateState
): Set<string> {
    const inUse = new Set<string>();
    for (const domain of domains) {
        const dir = certificateDirForDomain(domain, lastLocalCertificateState);
        if (dir) inUse.add(dir);
    }
    return inUse;
}

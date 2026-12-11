// Kept free of config/db imports so it can be unit tested without the
// config <-> logger import cycle that TraefikConfigManager pulls in.

/**
 * The local wildcard certificate covering `domain`, if any. A wildcard covers
 * one level of subdomain, so the only candidate is the certificate stored
 * under the part of the domain after its first label: a direct lookup
 * instead of a scan over every certificate, which matters once a node holds
 * thousands of domains and certificates and checks them every cycle.
 */
export function findCoveringWildcard(
    domain: string,
    lastLocalCertificateState: Map<
        string,
        { exists: boolean; wildcard: boolean | null }
    >
): string | null {
    const dot = domain.indexOf(".");
    if (dot === -1) {
        return null;
    }
    const parent = domain.slice(dot + 1);
    const state = lastLocalCertificateState.get(parent);
    return state?.exists && state.wildcard ? parent : null;
}

/**
 * Check if a domain is covered by existing wildcard certificates
 */
export function isDomainCoveredByWildcard(
    domain: string,
    lastLocalCertificateState: Map<
        string,
        { exists: boolean; wildcard: boolean | null }
    >
): boolean {
    return findCoveringWildcard(domain, lastLocalCertificateState) !== null;
}

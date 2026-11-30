// Kept free of config/db imports so it can be unit tested without the
// config <-> logger import cycle that TraefikConfigManager pulls in.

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
    for (const [certDomain, state] of lastLocalCertificateState) {
        if (state.exists && state.wildcard) {
            // If stored as example.com but is wildcard, check subdomains
            if (domain.endsWith("." + certDomain)) {
                // Check that it's only one level deep (wildcard only covers one level)
                const prefix = domain.substring(
                    0,
                    domain.length - ("." + certDomain).length
                );
                // If prefix contains a dot, it's more than one level deep
                if (!prefix.includes(".")) {
                    return true;
                }
            }
        }
    }
    return false;
}

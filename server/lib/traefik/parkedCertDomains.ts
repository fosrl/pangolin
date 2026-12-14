// Only the enterprise and SaaS builds fetch certificates from Pangolin, so
// there are no parked certificates to load on an OSS node.
export async function getParkedCertDomains(
    _options: { fresh?: boolean; exitNodeId?: number | null } = {}
): Promise<Set<string>> {
    return new Set();
}

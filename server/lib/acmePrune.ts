// Pure logic for pruning unused certificates from Traefik's acme.json.
// Kept free of config/db imports so it can be unit tested without the
// config <-> logger import cycle.

export type AcmeCertEntry = {
    domain?: { main?: string; sans?: string[] };
    [key: string]: unknown;
};

export type AcmeJsonFile = Record<
    string,
    { Certificates?: AcmeCertEntry[] | null; [key: string]: unknown } | null
>;

export type UnusedCert = {
    resolver: string;
    names: string[];
};

function certNames(cert: AcmeCertEntry): string[] {
    const names: string[] = [];
    if (typeof cert?.domain?.main === "string") {
        names.push(cert.domain.main);
    }
    if (Array.isArray(cert?.domain?.sans)) {
        for (const san of cert.domain.sans) {
            if (typeof san === "string") names.push(san);
        }
    }
    return names.map((n) => n.trim().toLowerCase()).filter(Boolean);
}

/**
 * A name is in use if it is one of the used hosts, or if it is a wildcard
 * (`*.example.com`) that covers a used host one level below it, or that
 * sits on a used host itself (wildcards on base domains are kept).
 */
function isNameUsed(name: string, usedHosts: Set<string>): boolean {
    if (usedHosts.has(name)) return true;
    if (!name.startsWith("*.")) return false;

    const parent = name.slice(2);
    if (usedHosts.has(parent)) return true;
    for (const host of usedHosts) {
        if (!host.endsWith("." + parent)) continue;
        const prefix = host.slice(0, host.length - parent.length - 1);
        if (prefix && !prefix.includes(".")) return true;
    }
    return false;
}

/**
 * Return the certificates in acme.json that no used host needs. A
 * certificate is kept if any of its names (main or SANs) is in use, so a
 * certificate is only reported when none of its names matches.
 * Certificates without any name are never reported.
 */
export function findUnusedAcmeCerts(
    acmeJson: AcmeJsonFile,
    usedHosts: Iterable<string>
): UnusedCert[] {
    const used = new Set(
        [...usedHosts].map((h) => h.trim().toLowerCase()).filter(Boolean)
    );
    const unused: UnusedCert[] = [];

    for (const [resolver, data] of Object.entries(acmeJson || {})) {
        if (!data || !Array.isArray(data.Certificates)) continue;
        for (const cert of data.Certificates) {
            const names = certNames(cert);
            if (names.length === 0) continue;
            if (!names.some((n) => isNameUsed(n, used))) {
                unused.push({ resolver, names });
            }
        }
    }
    return unused;
}

/**
 * Return a copy of acme.json without the given certificates. Everything
 * else (accounts, other resolvers, unknown keys) stays as it is.
 */
export function removeAcmeCerts(
    acmeJson: AcmeJsonFile,
    toRemove: UnusedCert[]
): AcmeJsonFile {
    const byResolver = new Map<string, Set<string>>();
    for (const cert of toRemove) {
        const set = byResolver.get(cert.resolver) ?? new Set<string>();
        set.add(cert.names.join(","));
        byResolver.set(cert.resolver, set);
    }

    const result: AcmeJsonFile = {};
    for (const [resolver, data] of Object.entries(acmeJson || {})) {
        const remove = byResolver.get(resolver);
        if (!data || !Array.isArray(data.Certificates) || !remove) {
            result[resolver] = data;
            continue;
        }
        result[resolver] = {
            ...data,
            Certificates: data.Certificates.filter(
                (cert) => !remove.has(certNames(cert).join(","))
            )
        };
    }
    return result;
}

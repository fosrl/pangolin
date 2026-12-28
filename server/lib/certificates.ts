import config from "@server/lib/config";
import { certificates, db } from "@server/db";
import { and, eq, gt, isNotNull, isNull, or, inArray, sql } from "drizzle-orm";
import { decrypt } from "@server/lib/crypto";
import logger from "@server/logger";
import { regionalCache as cache } from "#dynamic/lib/cache";
import { build } from "@server/build";

// Define the return type for clarity and type safety
export type CertificateResult = {
    id: number;
    domain: string;
    queriedDomain: string; // The domain that was originally requested (may differ for wildcards)
    wildcard: boolean | null;
    certFile: string | null;
    keyFile: string | null;
    expiresAt: number | null;
    updatedAt?: number | null;
};

// expiresAt is in unix seconds. A certificate with an unknown expiry is kept.
function isExpired(cert: CertificateResult): boolean {
    return cert.expiresAt != null && cert.expiresAt <= Date.now() / 1000;
}

// Cache key prefixes: full rows (with the encrypted PEMs) and rows without
// them, for callers that only need to know a certificate exists.
const CERT_CACHE_PREFIX = "cert:";
const CERT_INFO_CACHE_PREFIX = "certinfo:";
const CERT_CACHE_TTL_SECONDS = 180;
// How long a certificate-info cache hit is kept in this process before Redis
// is asked again. The traefik config is rebuilt every few seconds on every
// exit node; without this each rebuild reads every routed domain's entry from
// Redis. Misses are never kept, so a newly issued certificate is found on the
// next rebuild.
const CERT_INFO_LOCAL_TTL_SECONDS = 60;

/**
 * The valid certificate for each domain, with the decrypted certificate and
 * key.
 */
export async function getValidCertificatesForDomains(
    domains: Set<string>,
    useCache: boolean = true
): Promise<Array<CertificateResult>> {
    return lookupCertificates(domains, useCache, true);
}

/**
 * Like getValidCertificatesForDomains, but without the certificate and key
 * (certFile and keyFile are null). For callers that only need to know which
 * domains have a valid certificate, such as building the traefik config: it
 * is cached separately and never moves or decrypts the PEMs.
 */
export async function getValidCertificateInfoForDomains(
    domains: Set<string>
): Promise<Array<CertificateResult>> {
    return lookupCertificates(domains, true, false);
}

/**
 * Drop a domain's cached certificate lookups, so the next lookup reads the
 * database.
 */
export async function invalidateCertificateCache(
    domain: string
): Promise<void> {
    await cache.del([
        `${CERT_CACHE_PREFIX}${domain}`,
        `${CERT_INFO_CACHE_PREFIX}${domain}`
    ]);
}

async function lookupCertificates(
    domains: Set<string>,
    useCache: boolean,
    withKeys: boolean
): Promise<Array<CertificateResult>> {
    const finalResults: CertificateResult[] = [];
    const domainsToQuery = new Set<string>();
    const prefix = withKeys ? CERT_CACHE_PREFIX : CERT_INFO_CACHE_PREFIX;
    const cacheGet = <T>(key: string) =>
        withKeys
            ? cache.get<T>(key)
            : cache.getLocalFirst<T>(key, CERT_INFO_LOCAL_TTL_SECONDS);

    // 1. Check cache first if enabled
    if (useCache) {
        for (const domain of domains) {
            const cacheKey = `${prefix}${domain}`;
            const cachedCert = await cacheGet<CertificateResult>(cacheKey);
            if (cachedCert && !isExpired(cachedCert)) {
                finalResults.push(cachedCert); // Valid cache hit
            } else {
                // Also check for a wildcard cache entry covering this domain's parent
                const parts = domain.split(".");
                let wildcardHit = false;
                if (parts.length > 1) {
                    const parentDomain = parts.slice(1).join(".");
                    const wildcardCacheKey = `${prefix}*.${parentDomain}`;
                    const cachedWildcard =
                        await cacheGet<CertificateResult>(wildcardCacheKey);
                    if (cachedWildcard && !isExpired(cachedWildcard)) {
                        // Re-stamp queriedDomain so callers see the originally requested domain
                        finalResults.push({
                            ...cachedWildcard,
                            queriedDomain: domain
                        });
                        wildcardHit = true;
                    }
                }
                if (!wildcardHit) {
                    domainsToQuery.add(domain); // Cache miss or expired
                }
            }
        }
    } else {
        // If caching is disabled, add all domains to the query set
        domains.forEach((d) => domainsToQuery.add(d));
    }

    // 2. If all domains were resolved from the cache, return early
    if (domainsToQuery.size === 0) {
        return withKeys ? decryptFinalResults(finalResults) : finalResults;
    }

    // 3. Prepare domains for the database query
    const domainsToQueryArray = Array.from(domainsToQuery);
    const parentDomainsToQuery = new Set<string>();

    domainsToQueryArray.forEach((domain) => {
        const parts = domain.split(".");
        // A wildcard can only match a domain with at least two parts (e.g., example.com)
        if (parts.length > 1) {
            parentDomainsToQuery.add(parts.slice(1).join("."));
        }
    });

    const parentDomainsArray = Array.from(parentDomainsToQuery);

    // Build wildcard variants: for each parent domain "example.com", also query "*.example.com"
    const wildcardPrefixedArray =
        build != "saas" ? parentDomainsArray.map((d) => `*.${d}`) : [];

    // 4. Build and execute a single, efficient Drizzle query
    // This query fetches all potential exact and wildcard matches in one database round-trip.
    const potentialCerts = await db
        .select({
            certId: certificates.certId,
            domain: certificates.domain,
            wildcard: certificates.wildcard,
            expiresAt: certificates.expiresAt,
            updatedAt: certificates.updatedAt,
            // Not even read from the database when only the info is wanted
            certFile: withKeys ? certificates.certFile : sql<null>`null`,
            keyFile: withKeys ? certificates.keyFile : sql<null>`null`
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
                ),
                or(
                    // Condition for exact matches on the requested domains
                    inArray(certificates.domain, domainsToQueryArray),
                    // Condition for wildcard matches on the parent domains (stored as "example.com" or "*.example.com")
                    parentDomainsArray.length > 0
                        ? and(
                              inArray(certificates.domain, [
                                  ...parentDomainsArray,
                                  ...wildcardPrefixedArray
                              ]),
                              eq(certificates.wildcard, true)
                          )
                        : // If there are no possible parent domains, this condition is false
                          sql`false`
                )
            )
        );

    // Helper to normalize a wildcard cert's domain to its bare parent domain (strips leading "*.")
    const normalizeWildcardDomain = (domain: string): string =>
        domain.startsWith("*.") ? domain.slice(2) : domain;

    // 5. Process the database results, prioritizing exact matches over wildcards
    const exactMatches = new Map<string, (typeof potentialCerts)[0]>();
    const wildcardMatches = new Map<string, (typeof potentialCerts)[0]>();

    for (const cert of potentialCerts) {
        if (cert.wildcard) {
            // Normalize to bare parent domain so lookups are consistent regardless of storage format
            wildcardMatches.set(normalizeWildcardDomain(cert.domain), cert);
        } else {
            exactMatches.set(cert.domain, cert);
        }
    }

    for (const domain of domainsToQuery) {
        let foundCert: (typeof potentialCerts)[0] | undefined = undefined;

        // Priority 1: Check for an exact match (non-wildcard)
        if (exactMatches.has(domain)) {
            foundCert = exactMatches.get(domain);
        }
        // Priority 2: Check for a wildcard certificate whose normalized domain equals the queried domain
        else {
            const normalizedDomain = normalizeWildcardDomain(domain);
            if (wildcardMatches.has(normalizedDomain)) {
                foundCert = wildcardMatches.get(normalizedDomain);
            }
            // Priority 3: Check for a wildcard match on the parent domain
            else {
                const parts = normalizedDomain.split(".");
                if (parts.length > 1) {
                    const parentDomain = parts.slice(1).join(".");
                    if (wildcardMatches.has(parentDomain)) {
                        foundCert = wildcardMatches.get(parentDomain);
                    }
                }
            }
        }

        // If a certificate was found, format it, add to results, and cache it
        if (foundCert) {
            logger.debug(
                `Creating result cert for ${domain} using cert from ${foundCert.domain}`
            );
            const resultCert: CertificateResult = {
                id: foundCert.certId,
                domain: foundCert.domain, // The actual domain of the cert record
                queriedDomain: domain, // The domain that was originally requested
                wildcard: foundCert.wildcard,
                certFile: foundCert.certFile,
                keyFile: foundCert.keyFile,
                expiresAt: foundCert.expiresAt,
                updatedAt: foundCert.updatedAt
            };

            finalResults.push(resultCert);

            // Add to cache for future requests, using the *requested domain* as the key
            if (useCache) {
                const cacheKey = `${prefix}${domain}`;
                await cache.set(cacheKey, resultCert, CERT_CACHE_TTL_SECONDS);

                // Also cache wildcard certs under a pattern key so other subdomains
                // can find them without a DB round-trip
                if (resultCert.wildcard) {
                    const normalizedCertDomain = normalizeWildcardDomain(
                        resultCert.domain
                    );
                    const wildcardCacheKey = `${prefix}*.${normalizedCertDomain}`;
                    await cache.set(
                        wildcardCacheKey,
                        resultCert,
                        CERT_CACHE_TTL_SECONDS
                    );
                }
            }
        }
    }

    return withKeys ? decryptFinalResults(finalResults) : finalResults;
}

function decryptFinalResults(
    finalResults: CertificateResult[]
): CertificateResult[] {
    const secret = config.getRawConfig().server.secret!;
    const validCertsDecrypted = finalResults.map((cert) => {
        // Decrypt and save certificate file
        const decryptedCert = decrypt(
            cert.certFile!, // is not null from query
            secret
        );

        // Decrypt and save key file
        const decryptedKey = decrypt(cert.keyFile!, secret);

        // Return only the certificate data without org information
        return {
            ...cert,
            certFile: decryptedCert,
            keyFile: decryptedKey
        };
    });

    return validCertsDecrypted;
}

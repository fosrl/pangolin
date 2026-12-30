import { db, orgs } from "@server/db";
import { eq } from "drizzle-orm";
import cache from "#dynamic/lib/cache";

const CACHE_TTL_SECONDS = 300;

function cacheKey(orgId: string): string {
    return `org:ipv6Prefix:${orgId}`;
}

/**
 * An org's IPv6 prefix (orgs.ipv6Prefix), or null when the org has IPv6 over
 * the tunnel off. Cached, since target generation asks for it once per
 * resource: the prefix is set when the org is created and never changes.
 */
export async function getOrgIpv6Prefix(orgId: string): Promise<string | null> {
    const key = cacheKey(orgId);
    // the cache stores "" for an org without a prefix, so it can tell that
    // apart from a miss
    const cached = await cache.get<string>(key);
    if (cached !== undefined) {
        return cached || null;
    }

    const [org] = await db
        .select({ ipv6Prefix: orgs.ipv6Prefix })
        .from(orgs)
        .where(eq(orgs.orgId, orgId))
        .limit(1);
    if (!org) {
        return null;
    }

    await cache.set(key, org.ipv6Prefix ?? "", CACHE_TTL_SECONDS);
    return org.ipv6Prefix || null;
}

/**
 * Drops the cached prefix, for when an org ID is created (again): an org
 * deleted and recreated under the same ID can have a different prefix.
 */
export async function forgetOrgIpv6Prefix(orgId: string): Promise<void> {
    await cache.del(cacheKey(orgId));
}

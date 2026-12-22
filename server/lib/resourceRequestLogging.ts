import { db, resources } from "@server/db";
import cache from "#dynamic/lib/cache";
import logger from "@server/logger";
import { eq, inArray } from "drizzle-orm";

const CACHE_TTL_SECONDS = 300;

function cacheKey(resourceId: number) {
    return `resource_${resourceId}_requestLogging`;
}

/**
 * Whether HTTP request logs (which also feed the request analytics) should be
 * written for a public resource. Defaults to true when the resource can't be
 * found or the lookup fails, so logging is never dropped by accident.
 */
export async function isResourceRequestLoggingEnabled(
    resourceId: number
): Promise<boolean> {
    const key = cacheKey(resourceId);
    const cached = await cache.get<boolean>(key);
    if (cached !== undefined) {
        return cached;
    }

    try {
        const [row] = await db
            .select({ requestLogging: resources.requestLogging })
            .from(resources)
            .where(eq(resources.resourceId, resourceId))
            .limit(1);

        const enabled = row ? row.requestLogging : true;
        await cache.set(key, enabled, CACHE_TTL_SECONDS);
        return enabled;
    } catch (error) {
        logger.error(
            `Failed to read request logging setting for resource ${resourceId}:`,
            error
        );
        return true;
    }
}

/**
 * Returns the subset of the given resource ids that have request logging
 * turned off.
 */
export async function getResourcesWithRequestLoggingDisabled(
    resourceIds: number[]
): Promise<Set<number>> {
    const unique = Array.from(new Set(resourceIds));
    if (unique.length === 0) {
        return new Set();
    }

    const rows = await db
        .select({
            resourceId: resources.resourceId,
            requestLogging: resources.requestLogging
        })
        .from(resources)
        .where(inArray(resources.resourceId, unique));

    return new Set(
        rows.filter((r) => !r.requestLogging).map((r) => r.resourceId)
    );
}

/**
 * Call after changing a resource's requestLogging setting so the change takes
 * effect right away instead of after the cache TTL.
 */
export async function invalidateResourceRequestLoggingCache(
    resourceId: number
) {
    await cache.del(cacheKey(resourceId));
}

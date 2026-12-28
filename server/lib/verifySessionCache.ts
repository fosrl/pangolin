import { createLocalCache } from "@server/lib/createLocalCache";
import logger from "@server/logger";
import {
    publishVerifySessionCacheInvalidation,
    subscribeVerifySessionCacheInvalidations
} from "#dynamic/lib/verifySessionCacheTransport";

/**
 * What verifySession reads from the database, kept in this process.
 *
 * Every proxied request goes through verifySession, and on remote pops each
 * database read crosses the WireGuard tunnel to AWS, so its reads are kept
 * for VERIFY_CACHE_TTL_SECONDS. A change doesn't wait for that: whatever
 * makes it calls invalidateVerifySessionCache with what it changed, and every
 * node drops the matching entries (through Redis on the enterprise and SaaS
 * builds). The TTL only bounds how long a change that sends no signal takes.
 */

export const VERIFY_CACHE_TTL_SECONDS = 30;

const MAX_KEYS = 50000;

// Reads after an invalidation may go to a read replica that hasn't seen the
// change yet and cache the old value again, so matching entries are dropped
// a second time after this long.
const REPLICA_LAG_REINVALIDATE_MS = 2000;

/** What an entry was built from, so a change can find it. */
export type VerifySessionCacheTags = {
    orgId?: string;
    resourceId?: number;
    // the resource session it came from
    sessionId?: string;
    // the dashboard session it came from (SSO access)
    userSessionId?: string;
    userId?: string;
    // dropped by a change to any org or resource: for entries keyed by
    // something no single org owns, such as the redirects on a host
    anyOrg?: boolean;
};

/** What changed. Entries whose tags match are dropped on every node. */
export type VerifySessionCacheScope =
    | { orgId: string }
    | { resourceId: number }
    | { sessionId: string }
    | { userSessionId: string }
    | { userId: string }
    | { all: true };

type Entry = { value: unknown; tags: VerifySessionCacheTags };

const entries = createLocalCache(MAX_KEYS, VERIFY_CACHE_TTL_SECONDS);

export const verifySessionCache = {
    get<T>(key: string): T | undefined {
        const entry = entries.get<Entry>(key);
        return entry === undefined ? undefined : (entry.value as T);
    },

    set(
        key: string,
        value: unknown,
        tags: VerifySessionCacheTags,
        ttlSeconds: number = VERIFY_CACHE_TTL_SECONDS
    ): void {
        entries.set(key, { value, tags } satisfies Entry, ttlSeconds);
    }
};

export function matchesScope(
    tags: VerifySessionCacheTags,
    scope: VerifySessionCacheScope
): boolean {
    if ("all" in scope) {
        return true;
    }
    if ("orgId" in scope) {
        return tags.anyOrg === true || tags.orgId === scope.orgId;
    }
    if ("resourceId" in scope) {
        return tags.anyOrg === true || tags.resourceId === scope.resourceId;
    }
    if ("sessionId" in scope) {
        return tags.sessionId === scope.sessionId;
    }
    if ("userSessionId" in scope) {
        return tags.userSessionId === scope.userSessionId;
    }
    return tags.userId === scope.userId;
}

/** Drops this process's entries that match the scope. */
export function invalidateLocalVerifySessionCache(
    scope: VerifySessionCacheScope
): number {
    let dropped = 0;
    for (const key of entries.keys()) {
        const entry = entries.get<Entry>(key);
        if (entry && matchesScope(entry.tags, scope)) {
            entries.del(key);
            dropped++;
        }
    }
    if (dropped > 0) {
        logger.debug(
            `Dropped ${dropped} verify session cache entries for ${JSON.stringify(scope)}`
        );
    }
    return dropped;
}

function applyInvalidation(scope: VerifySessionCacheScope): void {
    invalidateLocalVerifySessionCache(scope);
    setTimeout(
        () => invalidateLocalVerifySessionCache(scope),
        REPLICA_LAG_REINVALIDATE_MS
    ).unref();
}

/**
 * Drops the cached verifySession reads a change affects, on every node. Call
 * it after the change commits. It never throws: if the signal can't be sent,
 * other nodes pick the change up when their entries expire.
 */
export async function invalidateVerifySessionCache(
    scope: VerifySessionCacheScope
): Promise<void> {
    applyInvalidation(scope);
    try {
        await publishVerifySessionCacheInvalidation(scope);
    } catch (error) {
        logger.warn(
            `Failed to send verify session cache invalidation for ${JSON.stringify(scope)}:`,
            error
        );
    }
}

subscribeVerifySessionCacheInvalidations(applyInvalidation);

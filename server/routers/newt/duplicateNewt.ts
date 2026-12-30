import cache from "#dynamic/lib/cache";
import logger from "@server/logger";
import type { ExitNodePingResult } from "#dynamic/lib/exitNodes";

// Each newt process generates a fresh WireGuard key on start, so a site's key
// only ever moves forward. If a key that was replaced comes back, a second
// newt is running with the same site credentials and the two are taking the
// site from each other on every register.
export const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 16;
const WARN_INTERVAL_SECONDS = 10 * 60;

// publicKey -> time (ms) it was replaced as the site's key
export type DisplacedKeys = Record<string, number>;

const displacedCacheKey = (siteId: number) => `newt:displaced-keys:${siteId}`;
const warnedCacheKey = (siteId: number) => `newt:duplicate-warned:${siteId}`;

/**
 * Records that `oldKey` was replaced by `newKey` and reports whether `newKey`
 * is itself a key this site lost within the window (a ping-pong).
 */
export function recordKeySwap(
    displaced: DisplacedKeys,
    oldKey: string,
    newKey: string,
    now: number
): { displaced: DisplacedKeys; isPingPong: boolean } {
    const lostAt = displaced[newKey];
    const isPingPong =
        lostAt !== undefined && now - lostAt < DUPLICATE_WINDOW_MS;

    const next: DisplacedKeys = {};
    for (const [key, at] of Object.entries(displaced)) {
        if (key !== newKey && now - at < DUPLICATE_WINDOW_MS) {
            next[key] = at;
        }
    }
    next[oldKey] = now;

    const entries = Object.entries(next);
    if (entries.length > MAX_TRACKED_KEYS) {
        entries.sort((a, b) => b[1] - a[1]);
        return {
            displaced: Object.fromEntries(entries.slice(0, MAX_TRACKED_KEYS)),
            isPingPong
        };
    }

    return { displaced: next, isPingPong };
}

/**
 * When duplicate newts are swapping a site, keep it on its current exit node
 * instead of following whichever newt registered last. Moving it takes the
 * site's resources off one exit node's Traefik and onto another's on every
 * swap. A node the newt reported as unreachable or full still gets left.
 *
 * A newt that thinks it is still connected leaves its current node out of the
 * ping results, which is the usual case here since the other newt took the
 * site from it. `currentNodeAvailable` says whether the server would offer that
 * node to the site, and decides when the results don't mention it.
 */
export function pickPinnedExitNode(
    currentExitNodeId: number | null | undefined,
    selectedExitNodeId: number | undefined,
    pingResults: ExitNodePingResult[] | undefined,
    currentNodeAvailable: boolean
): number | undefined {
    if (!currentExitNodeId || !selectedExitNodeId) return undefined;
    if (currentExitNodeId === selectedExitNodeId) return undefined;

    const current = pingResults?.find(
        (r) => r.exitNodeId === currentExitNodeId
    );
    if (!current) return currentNodeAvailable ? currentExitNodeId : undefined;
    if (current.error || !(current.weight > 0)) return undefined;

    return currentExitNodeId;
}

/**
 * Tracks key swaps for a site in the shared cache. Returns true when the
 * registering key is one the site lost within the window.
 */
export async function detectDuplicateNewt(
    siteId: number,
    currentKey: string,
    registeringKey: string
): Promise<boolean> {
    try {
        const cacheKey = displacedCacheKey(siteId);
        const displaced = (await cache.get<DisplacedKeys>(cacheKey)) ?? {};
        const result = recordKeySwap(
            displaced,
            currentKey,
            registeringKey,
            Date.now()
        );
        await cache.set(
            cacheKey,
            result.displaced,
            Math.ceil(DUPLICATE_WINDOW_MS / 1000)
        );
        return result.isPingPong;
    } catch (error) {
        logger.error(
            `Failed to track newt key swap for site ${siteId}: ${error}`
        );
        return false;
    }
}

/**
 * True at most once per interval per site, so a site with duplicate newts
 * logs and warns its newts every few minutes rather than on every register.
 */
export async function shouldWarnDuplicateNewt(
    siteId: number
): Promise<boolean> {
    try {
        const key = warnedCacheKey(siteId);
        if (await cache.get(key)) return false;
        await cache.set(key, true, WARN_INTERVAL_SECONDS);
        return true;
    } catch {
        return false;
    }
}

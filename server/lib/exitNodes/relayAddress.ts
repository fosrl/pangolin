// A gerbil-type exit node whose reachableAt is "redis://<name>" has no HTTP
// address Pangolin can call. Its requests go over Redis to the Pangolin whose
// gerbil.exit_node_name is <name>, which calls the gerbil next to it. The name
// keeps reachableAt unique per gerbil.
export const REDIS_RELAY_SCHEME = "redis://";

/**
 * Returns <name> for a "redis://<name>" reachableAt, or null for anything
 * else (an http(s) address, empty, or missing).
 */
export function getRedisRelayName(
    reachableAt: string | null | undefined
): string | null {
    if (!reachableAt?.startsWith(REDIS_RELAY_SCHEME)) {
        return null;
    }
    const name = reachableAt
        .slice(REDIS_RELAY_SCHEME.length)
        .replace(/\/+$/, "");
    return name || null;
}

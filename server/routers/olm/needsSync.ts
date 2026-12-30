import semver from "semver";

// olm/sync and the config version in pings both first shipped in this release
const FIRST_SYNC_VERSION = "1.4.0";

/**
 * Whether a pinging olm has to be sent its full config.
 *
 * Comparing versions isn't enough after a reconnect. The count can restart
 * while the olm is away, and messages sent to a dead socket are counted but
 * never received, so both sides can hold the same number with different
 * configs. `firstPing` (no sync or register yet on this connection) therefore
 * always syncs.
 */
export function olmNeedsSync({
    firstPing,
    olmVersion,
    reportedVersion,
    currentVersion
}: {
    firstPing: boolean;
    olmVersion: string | null | undefined;
    reportedVersion: number | null | undefined;
    currentVersion: number | null | undefined;
}): boolean {
    if (firstPing) {
        return true;
    }
    if (currentVersion == null) {
        return false;
    }
    if (reportedVersion == null) {
        // olm leaves the version out of the ping when it is 0. Olms from
        // before sync existed never send one, and would be synced forever.
        return (
            currentVersion !== 0 &&
            !!semver.valid(olmVersion) &&
            semver.gte(olmVersion!, FIRST_SYNC_VERSION)
        );
    }
    return reportedVersion !== currentVersion;
}

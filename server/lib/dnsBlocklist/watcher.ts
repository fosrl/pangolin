import logger from "@server/logger";
import { getBlocklistSource } from "./source";
import { getOrgIdsWithDnsBlocking } from "./pushBlocklist";
import { pushPoliciesForOrg } from "@server/lib/olmPolicies";

const CHECK_INTERVAL_MS = 60_000;

/**
 * Starts the blocklist source's background updates and pushes new lists to the
 * devices of orgs that use DNS blocking whenever the source changes: a new
 * version downloaded from the API, or a replaced file on disk.
 */
export function startDnsBlocklistWatcher(): NodeJS.Timeout {
    let lastVersion: string | null = null;
    getBlocklistSource().start?.();

    const timer = setInterval(async () => {
        try {
            const version = await getBlocklistSource().getVersion();
            if (lastVersion !== null && version !== lastVersion) {
                logger.info("DNS blocklist source changed, pushing updates");
                for (const orgId of await getOrgIdsWithDnsBlocking()) {
                    await pushPoliciesForOrg(orgId);
                }
            }
            lastVersion = version;
        } catch (error) {
            logger.error("DNS blocklist watcher failed:", error);
        }
    }, CHECK_INTERVAL_MS);
    timer.unref();
    return timer;
}

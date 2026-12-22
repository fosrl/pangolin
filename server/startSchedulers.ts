import { build } from "@server/build";
import { startPingAccumulator } from "./routers/newt/pingAccumulator";
import { startHolePunchAccumulator } from "@server/lib/holePunchAccumulator";
import { startOlmOfflineChecker } from "./routers/olm";
import { startNewtOfflineChecker } from "./routers/newt";
import { initTelemetryClient } from "@server/lib/telemetry";
import { initLogCleanupInterval } from "@server/lib/cleanupLogs";
import { initAcmeCertSync } from "@server/lib/acmeCertSync";
import { startRebuildQueueProcessor } from "@server/lib/rebuildClientAssociations";
import { initTestLinkCleanupInterval } from "@server/lib/idp/testLinks";
import { startDnsBlocklistWatcher } from "@server/lib/dnsBlocklist";
import { startRemoteListRefresher } from "#dynamic/lib/dnsBlocklist/remoteLists";
import { initMcpOAuthCleanupInterval } from "@server/mcp/oauth/provider";

export function startSchedulers() {
    // Start the ping accumulator for all builds - it batches per-site online/lastPing
    // updates into periodic bulk writes, preventing connection pool exhaustion.
    startPingAccumulator();
    // Batches lastHolePunch writes; the live value is kept in the cache.
    startHolePunchAccumulator();

    if (build !== "saas") {
        startOlmOfflineChecker(); // this is to handle the offline check for olms
        startNewtOfflineChecker(); // this is to handle the offline check for newts
    }

    initTelemetryClient();

    initLogCleanupInterval();
    // all builds: unlike logs, test link results are cleaned up on saas too
    initTestLinkCleanupInterval();
    initMcpOAuthCleanupInterval();
    startDnsBlocklistWatcher();
    startRemoteListRefresher();
    initAcmeCertSync();
    startRebuildQueueProcessor();
}

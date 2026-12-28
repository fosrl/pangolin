import { flushBandwidthToDb } from "@server/routers/newt/handleReceiveBandwidthMessage";
import { flushConnectionLogToDb } from "#dynamic/routers/newt";
import { flushDnsQueryLogToDb } from "#dynamic/lib/dnsBlocklist/logs";
import { flushAiGovernanceLogToDb } from "#dynamic/lib/aiGovernance/logs";
import { flushSiteBandwidthToDb } from "@server/routers/gerbil/receiveBandwidth";
import { stopPingAccumulator } from "@server/routers/newt/pingAccumulator";
import { stopHolePunchAccumulator } from "@server/lib/holePunchAccumulator";
import { cleanup as wsCleanup } from "#dynamic/routers/ws";
import { shutdownUsageRecorder } from "@server/lib/aiBudgetEnforcement";
import { shutdownAiSessionLogger } from "@server/routers/aiGateway/logAiSession";

async function cleanup() {
    await stopPingAccumulator();
    await stopHolePunchAccumulator();
    await flushBandwidthToDb();
    await flushConnectionLogToDb();
    await flushDnsQueryLogToDb();
    await flushAiGovernanceLogToDb();
    await flushSiteBandwidthToDb();
    await shutdownUsageRecorder();
    await shutdownAiSessionLogger();
    await wsCleanup();

    process.exit(0);
}

export async function initCleanup() {
    // Handle process termination
    process.on("SIGTERM", () => cleanup());
    process.on("SIGINT", () => cleanup());
}

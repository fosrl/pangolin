import { db, orgs } from "@server/db";
import { cleanUpOldLogs as cleanUpOldAccessLogs } from "#dynamic/lib/logAccessAudit";
import { cleanUpOldLogs as cleanUpOldActionLogs } from "#dynamic/middlewares/logActionAudit";
import { cleanUpOldLogs as cleanUpOldRequestLogs } from "@server/routers/badger/logRequestAudit";
import {
    cleanUpOldLogs as cleanUpOldConnectionLogs,
    cleanUpOldSshSessionLogs
} from "#dynamic/routers/newt";
import { cleanUpOldDnsBlockLogs } from "#dynamic/lib/dnsBlocklist/logs";
import { cleanUpOldLogs as cleanUpOldAiSessionLogs } from "@server/routers/aiGateway/logAiSession";
import { gt, or } from "drizzle-orm";
import { cleanUpOldFingerprintSnapshots } from "@server/routers/olm/fingerprintingUtils";
import { build } from "@server/build";

export function initLogCleanupInterval() {
    if (build == "saas") {
        // skip log cleanup for saas builds
        return null;
    }
    return setInterval(
        async () => {
            const orgsToClean = await db
                .select({
                    orgId: orgs.orgId,
                    settingsLogRetentionDaysAction:
                        orgs.settingsLogRetentionDaysAction,
                    settingsLogRetentionDaysAccess:
                        orgs.settingsLogRetentionDaysAccess,
                    settingsLogRetentionDaysRequest:
                        orgs.settingsLogRetentionDaysRequest,
                    settingsLogRetentionDaysConnection:
                        orgs.settingsLogRetentionDaysConnection,
                    settingsLogRetentionDaysAISessions:
                        orgs.settingsLogRetentionDaysAISessions,
                    settingsLogRetentionDaysSsh:
                        orgs.settingsLogRetentionDaysSsh,
                    settingsLogRetentionDaysDnsBlock:
                        orgs.settingsLogRetentionDaysDnsBlock
                })
                .from(orgs)
                .where(
                    or(
                        gt(orgs.settingsLogRetentionDaysAction, 0),
                        gt(orgs.settingsLogRetentionDaysAccess, 0),
                        gt(orgs.settingsLogRetentionDaysRequest, 0),
                        gt(orgs.settingsLogRetentionDaysConnection, 0),
                        gt(orgs.settingsLogRetentionDaysAISessions, 0),
                        gt(orgs.settingsLogRetentionDaysSsh, 0),
                        gt(orgs.settingsLogRetentionDaysDnsBlock, 0)
                    )
                );

            // TODO: handle when there are multiple nodes doing this clearing using redis
            for (const org of orgsToClean) {
                const {
                    orgId,
                    settingsLogRetentionDaysAction,
                    settingsLogRetentionDaysAccess,
                    settingsLogRetentionDaysRequest,
                    settingsLogRetentionDaysConnection,
                    settingsLogRetentionDaysAISessions,
                    settingsLogRetentionDaysSsh,
                    settingsLogRetentionDaysDnsBlock
                } = org;

                if (settingsLogRetentionDaysAction > 0) {
                    await cleanUpOldActionLogs(
                        orgId,
                        settingsLogRetentionDaysAction
                    );
                }

                if (settingsLogRetentionDaysAccess > 0) {
                    await cleanUpOldAccessLogs(
                        orgId,
                        settingsLogRetentionDaysAccess
                    );
                }

                if (settingsLogRetentionDaysRequest > 0) {
                    await cleanUpOldRequestLogs(
                        orgId,
                        settingsLogRetentionDaysRequest
                    );
                }

                if (settingsLogRetentionDaysConnection > 0) {
                    await cleanUpOldConnectionLogs(
                        orgId,
                        settingsLogRetentionDaysConnection
                    );
                }

                if (settingsLogRetentionDaysAISessions > 0) {
                    await cleanUpOldAiSessionLogs(
                        orgId,
                        settingsLogRetentionDaysAISessions
                    );
                }

                if (settingsLogRetentionDaysSsh > 0) {
                    await cleanUpOldSshSessionLogs(
                        orgId,
                        settingsLogRetentionDaysSsh
                    );
                }

                if (settingsLogRetentionDaysDnsBlock > 0) {
                    await cleanUpOldDnsBlockLogs(
                        orgId,
                        settingsLogRetentionDaysDnsBlock
                    );
                }
            }

            await cleanUpOldFingerprintSnapshots(365);
        },
        3 * 60 * 60 * 1000
    ); // every 3 hours
}

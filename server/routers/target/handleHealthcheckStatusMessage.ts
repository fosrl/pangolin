import { primaryDb, targetHealthCheck } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { Newt } from "@server/db";
import { eq, and, inArray, isNull, ne, or } from "drizzle-orm";
import logger from "@server/logger";
import { withRetry } from "@server/lib/dbRetry";
import {
    alertTransaction,
    fireHealthCheckHealthyAlert,
    fireHealthCheckUnhealthyAlert
} from "@server/lib/alerts";

interface TargetHealthStatus {
    status: string;
    lastCheck: string;
    checkCount: number;
    lastError?: string;
    config: {
        id: string; // this could be the hc id or the target id, depending on the version of newt
        hcEnabled: boolean;
        hcPath?: string;
        hcScheme?: string;
        hcMode?: string;
        hcHostname?: string;
        hcPort?: number;
        hcInterval?: number;
        hcUnhealthyInterval?: number;
        hcTimeout?: number;
        hcHeaders?: any;
        hcFollowRedirects?: boolean;
        hcMethod?: string;
        hcTlsServerName?: string;
        hcHealthyThreshold?: number;
        hcUnhealthyThreshold?: number;
    };
}

interface HealthcheckStatusMessage {
    targets: Record<string, TargetHealthStatus>;
}

export const handleHealthcheckStatusMessage: MessageHandler = async (
    context
) => {
    const { message, client: c } = context;
    const newt = c as Newt;

    logger.debug("Handling healthcheck status message");

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    if (!newt.siteId) {
        logger.warn("Newt has no site ID");
        return;
    }

    const data = message.data as HealthcheckStatusMessage;

    if (!data.targets) {
        logger.warn("No targets data in healthcheck status message");
        return;
    }

    try {
        let successCount = 0;
        let errorCount = 0;

        const reportedIds = Object.keys(data.targets)
            .map((id) => parseInt(id))
            .filter((id) => !isNaN(id));

        // Only load health checks on this newt's site. This prevents
        // unauthorized updates to targets from other sites. Newt resends its
        // full status every minute, so read them all in one query.
        const checks = await withRetry(
            () =>
                primaryDb // using the primary db here in case it has just been updated and we are getting the immediate status back and it has not made it out to the repliacs yet
                    .select({
                        targetId: targetHealthCheck.targetId,
                        orgId: targetHealthCheck.orgId,
                        targetHealthCheckId:
                            targetHealthCheck.targetHealthCheckId,
                        name: targetHealthCheck.name,
                        hcHealth: targetHealthCheck.hcHealth,
                        hcEnabled: targetHealthCheck.hcEnabled
                    })
                    .from(targetHealthCheck)
                    .where(
                        and(
                            inArray(
                                targetHealthCheck.targetHealthCheckId,
                                reportedIds
                            ),
                            eq(targetHealthCheck.siteId, newt.siteId!)
                        )
                    ),
            "handleHealthcheckStatusMessage"
        );
        const checksById = new Map(
            checks.map((check) => [check.targetHealthCheckId, check])
        );

        // Process each target status update
        for (const [targetId, healthStatus] of Object.entries(data.targets)) {
            logger.debug(
                `Processing health status for target ${targetId}: ${healthStatus.status}${healthStatus.lastError ? ` (${healthStatus.lastError})` : ""}`
            );

            const targetIdNum = parseInt(targetId);
            if (isNaN(targetIdNum)) {
                logger.warn(`Invalid target ID: ${targetId}`);
                errorCount++;
                continue;
            }

            const targetCheck = checksById.get(targetIdNum);

            if (!targetCheck) {
                logger.debug(
                    `Target ${targetId} not found or does not belong to site ${newt.siteId}`
                );
                errorCount++;
                continue;
            }

            if (!targetCheck.hcEnabled) {
                logger.debug(
                    `Health check for target ${targetId} is not enabled, skipping update`
                );
                continue;
            }

            // check if the status has changed
            if (targetCheck.hcHealth === healthStatus.status) {
                logger.debug(
                    `Health status for target ${targetId} is already ${healthStatus.status}, skipping update`
                );
                continue;
            }

            // Update the target's health status in the database and fire alert in a transaction
            await withRetry(
                () =>
                    alertTransaction(async (tx) => {
                        const [changed] = await tx.trx
                            .update(targetHealthCheck)
                            .set({
                                hcHealth: healthStatus.status as
                                    "unknown" | "healthy" | "unhealthy"
                            })
                            .where(
                                and(
                                    eq(
                                        targetHealthCheck.targetHealthCheckId,
                                        targetCheck.targetHealthCheckId
                                    ),
                                    or(
                                        isNull(targetHealthCheck.hcHealth),
                                        ne(
                                            targetHealthCheck.hcHealth,
                                            healthStatus.status as
                                                | "unknown"
                                                | "healthy"
                                                | "unhealthy"
                                        )
                                    )
                                )
                            )
                            .returning({
                                id: targetHealthCheck.targetHealthCheckId
                            });

                        // Newt reports all its targets each time one changes,
                        // so another message handled at the same time may
                        // have saved this change and alerted already
                        if (!changed) {
                            return;
                        }

                        if (healthStatus.status === "unhealthy") {
                            await fireHealthCheckUnhealthyAlert(
                                targetCheck.orgId,
                                targetCheck.targetHealthCheckId,
                                targetCheck.name ?? undefined,
                                targetCheck.targetId,
                                undefined,
                                true,
                                tx
                            );
                        } else if (healthStatus.status === "healthy") {
                            await fireHealthCheckHealthyAlert(
                                targetCheck.orgId,
                                targetCheck.targetHealthCheckId,
                                targetCheck.name ?? undefined,
                                targetCheck.targetId,
                                undefined,
                                true,
                                tx
                            );
                        }
                    }),
                "handleHealthcheckStatusMessage"
            );

            logger.debug(
                `Updated health status for target ${targetId} to ${healthStatus.status}`
            );
            successCount++;
        }

        logger.debug(
            `Health status update complete: ${successCount} successful, ${errorCount} errors out of ${Object.keys(data.targets).length} targets`
        );
    } catch (error) {
        logger.error("Error processing healthcheck status message:", error);
    }

    return;
};

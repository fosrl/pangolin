import { db, primaryDb, targetHealthCheck } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { Newt } from "@server/db";
import { eq, and, ne } from "drizzle-orm";
import logger from "@server/logger";
import {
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

        // Process each target status update
        for (const [targetId, healthStatus] of Object.entries(data.targets)) {
            logger.debug(
                `Processing health status for target ${targetId}: ${healthStatus.status}${healthStatus.lastError ? ` (${healthStatus.lastError})` : ""}`
            );

            // Verify the target belongs to this newt's site before updating
            // This prevents unauthorized updates to targets from other sites
            const targetIdNum = parseInt(targetId);
            if (isNaN(targetIdNum)) {
                logger.warn(`Invalid target ID: ${targetId}`);
                errorCount++;
                continue;
            }

            const [targetCheck] = await primaryDb // using the primary db here in case it has just been updated and we are getting the immediate status back and it has not made it out to the repliacs yet
                .select({
                    targetId: targetHealthCheck.targetId,
                    orgId: targetHealthCheck.orgId,
                    targetHealthCheckId: targetHealthCheck.targetHealthCheckId,
                    name: targetHealthCheck.name,
                    hcHealth: targetHealthCheck.hcHealth,
                    hcLastError: targetHealthCheck.hcLastError,
                    hcLastCheckedAt: targetHealthCheck.hcLastCheckedAt,
                    hcEnabled: targetHealthCheck.hcEnabled
                })
                .from(targetHealthCheck)
                .where(
                    and(
                        eq(targetHealthCheck.targetHealthCheckId, targetIdNum),
                        eq(targetHealthCheck.siteId, newt.siteId)
                    )
                )
                .limit(1);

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

            const parsedLastCheck = healthStatus.lastCheck
                ? Math.floor(Date.parse(healthStatus.lastCheck) / 1000)
                : NaN;
            const lastCheckedAt = Number.isFinite(parsedLastCheck)
                ? parsedLastCheck
                : null;
            const lastError =
                healthStatus.status === "healthy"
                    ? null
                    : healthStatus.lastError
                      ? healthStatus.lastError.slice(0, 1000)
                      : null;
            const statusChanged = targetCheck.hcHealth !== healthStatus.status;
            const errorChanged =
                (targetCheck.hcLastError ?? null) !== lastError;
            const checkedChanged =
                lastCheckedAt !== null &&
                targetCheck.hcLastCheckedAt !== lastCheckedAt;

            if (!statusChanged && !errorChanged && !checkedChanged) {
                logger.debug(
                    `Health status for target ${targetId} is already ${healthStatus.status}, skipping update`
                );
                continue;
            }

            await db.transaction(async (trx) => {
                await trx
                    .update(targetHealthCheck)
                    .set({
                        hcHealth: healthStatus.status as
                            "unknown" | "healthy" | "unhealthy",
                        hcLastError: lastError,
                        hcLastCheckedAt:
                            lastCheckedAt ?? targetCheck.hcLastCheckedAt ?? null
                    })
                    .where(
                        eq(
                            targetHealthCheck.targetHealthCheckId,
                            targetCheck.targetHealthCheckId
                        )
                    );

                if (statusChanged && healthStatus.status === "unhealthy") {
                    await fireHealthCheckUnhealthyAlert(
                        targetCheck.orgId,
                        targetCheck.targetHealthCheckId,
                        targetCheck.name ?? undefined,
                        targetCheck.targetId,
                        undefined,
                        true,
                        trx
                    );
                } else if (statusChanged && healthStatus.status === "healthy") {
                    await fireHealthCheckHealthyAlert(
                        targetCheck.orgId,
                        targetCheck.targetHealthCheckId,
                        targetCheck.name ?? undefined,
                        targetCheck.targetId,
                        undefined,
                        true,
                        trx
                    );
                }
            });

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

import logger from "@server/logger";
import { processAlerts } from "#dynamic/lib/alerts";
import { db, targetHealthCheck } from "@server/db";
import { AlertTransaction, runAfterCommit } from "../alertTransaction";
import { recordStatusHistory } from "../recordStatusHistory";
import { and, eq, inArray } from "drizzle-orm";
import { fireHealthCheckUnhealthyAlert } from "./healthCheckEvents";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fire a `site_online` alert for the given site.
 *
 * Call this after the site has been confirmed reachable / connected so that
 * any matching `alertRules` can dispatch their email and webhook actions.
 *
 * @param orgId    - Organisation that owns the site.
 * @param siteId   - Numeric primary key of the site.
 * @param siteName - Human-readable name shown in notifications (optional).
 * @param extra    - Any additional key/value pairs to include in the payload.
 */
export async function fireSiteOnlineAlert(
    orgId: string,
    siteId: number,
    siteName?: string,
    extra?: Record<string, unknown>,
    tx?: AlertTransaction
): Promise<void> {
    try {
        await recordStatusHistory("site", siteId, orgId, "online", tx);

        await runAfterCommit(tx, async () => {
            await processAlerts({
                eventType: "site_online",
                orgId,
                siteId,
                data: {
                    ...(siteName != null ? { siteName } : {}),
                    ...extra
                }
            });
            await processAlerts({
                eventType: "site_toggle",
                orgId,
                siteId,
                data: {
                    siteId,
                    status: "online",
                    ...(siteName != null ? { siteName } : {}),
                    ...extra
                }
            });
        });
    } catch (err) {
        // Let the transaction roll back, so the caller can retry it
        if (tx) throw err;
        logger.error(
            `fireSiteOnlineAlert: unexpected error for siteId ${siteId}`,
            err
        );
    }
}

/**
 * Fire a `site_offline` alert for the given site.
 *
 * Call this after the site has been detected as unreachable / disconnected so
 * that any matching `alertRules` can dispatch their email and webhook actions.
 *
 * @param orgId    - Organisation that owns the site.
 * @param siteId   - Numeric primary key of the site.
 * @param siteName - Human-readable name shown in notifications (optional).
 * @param extra    - Any additional key/value pairs to include in the payload.
 */
export async function fireSiteOfflineAlert(
    orgId: string,
    siteId: number,
    siteName?: string,
    extra?: Record<string, unknown>,
    tx?: AlertTransaction
): Promise<void> {
    try {
        await recordStatusHistory("site", siteId, orgId, "offline", tx);

        const unhealthyHealthChecks = await (tx?.trx ?? db)
            .update(targetHealthCheck)
            .set({ hcHealth: "unhealthy" })
            .where(
                and(
                    eq(targetHealthCheck.orgId, orgId),
                    eq(targetHealthCheck.siteId, siteId),
                    eq(targetHealthCheck.hcEnabled, true) // only effect the ones that are enabled
                )
            )
            .returning();

        for (const healthCheck of unhealthyHealthChecks) {
            logger.info(
                `Marking health check ${healthCheck.targetHealthCheckId} unhealthy due to site ${siteId} being marked offline`
            );

            await fireHealthCheckUnhealthyAlert(
                healthCheck.orgId,
                healthCheck.targetHealthCheckId,
                healthCheck.name,
                healthCheck.targetId, // for the resource if we have one
                undefined,
                true,
                tx
            );
        }

        await runAfterCommit(tx, async () => {
            await processAlerts({
                eventType: "site_offline",
                orgId,
                siteId,
                data: {
                    ...(siteName != null ? { siteName } : {}),
                    ...extra
                }
            });
            await processAlerts({
                eventType: "site_toggle",
                orgId,
                siteId,
                data: {
                    siteId,
                    status: "offline",
                    ...(siteName != null ? { siteName } : {}),
                    ...extra
                }
            });
        });
    } catch (err) {
        // Let the transaction roll back, so the caller can retry it
        if (tx) throw err;
        logger.error(
            `fireSiteOfflineAlert: unexpected error for siteId ${siteId}`,
            err
        );
    }
}

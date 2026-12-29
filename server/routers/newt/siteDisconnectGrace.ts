import { db, primaryDb, sites } from "@server/db";
import { eq } from "drizzle-orm";
import logger from "@server/logger";
import { hasActiveConnections } from "#dynamic/routers/ws";
import { alertTransaction, fireSiteOfflineAlert } from "@server/lib/alerts";
import { withRetry } from "@server/lib/dbRetry";
import { getOfflineThresholds } from "@server/lib/offlineThresholds";

// A newt that shuts down cleanly (k8s rolling update, container restart)
// says so before closing its socket. The site shows offline right away, but
// the offline alert waits for the same threshold the offline checker uses,
// so a newt that comes back in time never alerts.
const pendingChecks = new Map<number, NodeJS.Timeout>();

export function scheduleSiteOfflineCheck(siteId: number, newtId: string) {
    const existing = pendingChecks.get(siteId);
    if (existing) {
        clearTimeout(existing);
    }

    const disconnectedAt = Math.floor(Date.now() / 1000);
    const timer = setTimeout(() => {
        pendingChecks.delete(siteId);
        confirmSiteOffline(siteId, newtId, disconnectedAt).catch((error) => {
            logger.error(
                `Error confirming site ${siteId} offline after disconnect`,
                error
            );
        });
    }, getOfflineThresholds().newtMs);
    timer.unref();

    pendingChecks.set(siteId, timer);
}

export async function confirmSiteOffline(
    siteId: number,
    newtId: string,
    disconnectedAt: number
) {
    const [site] = await primaryDb
        .select({
            orgId: sites.orgId,
            name: sites.name,
            online: sites.online,
            lastPing: sites.lastPing
        })
        .from(sites)
        .where(eq(sites.siteId, siteId));

    if (!site || site.online) {
        return;
    }

    // A ping since the disconnect means the newt (or another replica) is
    // back and the ping accumulator will mark the site online on its next
    // flush
    if (site.lastPing != null && site.lastPing > disconnectedAt) {
        return;
    }

    if (await hasActiveConnections(newtId)) {
        logger.debug(
            `Site ${siteId} disconnected but newt ${newtId} still has a connection - marking online`
        );
        await db
            .update(sites)
            .set({ online: true })
            .where(eq(sites.siteId, siteId));
        return;
    }

    logger.info(
        `Site ${siteId} still offline ${Math.floor(getOfflineThresholds().newtMs / 1000)}s after newt ${newtId} disconnected - firing offline alert`
    );

    // The site is already offline, so the offline checker won't pick this up
    // if it fails
    await withRetry(
        () =>
            alertTransaction((tx) =>
                fireSiteOfflineAlert(
                    site.orgId,
                    siteId,
                    site.name,
                    undefined,
                    tx
                )
            ),
        "confirmSiteOffline"
    );
}

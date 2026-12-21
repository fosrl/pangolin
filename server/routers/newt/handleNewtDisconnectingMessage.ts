import { MessageHandler } from "@server/routers/ws";
import { db, Newt, sites } from "@server/db";
import { eq } from "drizzle-orm";
import logger from "@server/logger";
import { hasOtherActiveConnections } from "#dynamic/routers/ws";
import { scheduleSiteOfflineCheck } from "./siteDisconnectGrace";
import { discardSitePing } from "./pingAccumulator";

/**
 * Handles disconnecting messages from sites to show disconnected in the ui.
 * The offline alert is deferred (see siteDisconnectGrace) so restarts don't
 * alert.
 */
export const handleNewtDisconnectingMessage: MessageHandler = async (
    context
) => {
    const { client: c } = context;
    const newt = c as Newt;

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    if (!newt.siteId) {
        logger.warn("Newt has no site ID!");
        return;
    }

    try {
        // Another replica of this newt (e.g. the new pod in a rolling update)
        // is still connected, so the site is not offline
        if (await hasOtherActiveConnections(newt.newtId)) {
            logger.debug(
                `Newt ${newt.newtId} disconnecting but has another active connection - keeping site ${newt.siteId} online`
            );
            return;
        }

        discardSitePing(newt.siteId);

        const [site] = await db
            .update(sites)
            .set({
                online: false
            })
            .where(eq(sites.siteId, newt.siteId))
            .returning({ siteId: sites.siteId });

        if (!site) {
            throw new Error(
                `Could not find site ${newt.siteId} to update disconnection from disconnect message`
            );
        }

        scheduleSiteOfflineCheck(site.siteId, newt.newtId);
    } catch (error) {
        logger.error("Error handling site disconnecting message", error);
    }
};

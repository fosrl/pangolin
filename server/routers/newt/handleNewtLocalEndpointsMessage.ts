import { z } from "zod";
import { db, Newt, primaryDb, sites } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import logger from "@server/logger";
import { eq } from "drizzle-orm";
import { fromError } from "zod-validation-error";
import { sendLocalEndpointsToClients } from "./localEndpoints";

const localEndpointsSchema = z.object({
    localEndpoints: z.array(z.string().max(100)).max(256).nullish()
});

// Handles newt/wg/local-endpoints: the endpoints a newt reported in its last
// get-config changed, e.g. it found its IPv6 address or got a port mapping.
export const handleNewtLocalEndpointsMessage: MessageHandler = async (
    context
) => {
    const newt = context.client as Newt;
    if (!newt?.siteId) {
        logger.warn("Local endpoints message from a newt with no site");
        return;
    }

    const parsed = localEndpointsSchema.safeParse(context.message.data);
    if (!parsed.success) {
        logger.warn(
            `Invalid local endpoints from newt ${newt.newtId}: ${fromError(parsed.error)}`
        );
        return;
    }
    const localEndpoints = parsed.data.localEndpoints ?? [];
    const stored = JSON.stringify(localEndpoints);

    const [site] = await primaryDb
        .select({ localEndpoints: sites.localEndpoints })
        .from(sites)
        .where(eq(sites.siteId, newt.siteId))
        .limit(1);
    if (!site || site.localEndpoints === stored) {
        return;
    }

    await db
        .update(sites)
        .set({ localEndpoints: stored })
        .where(eq(sites.siteId, newt.siteId));
    await sendLocalEndpointsToClients(newt.siteId, localEndpoints);
};

import { Olm } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import logger from "@server/logger";
import { parseSiteChainBatch } from "./batchUtils";
import { punchRelayedPeers } from "./punchRelayedPeers";

// An olm asks for its relayed sites a few at a time
const MAX_SITES = 256;

// Handles olm/wg/punch: a relayed olm wants to check if it can connect to
// sites directly. The answer goes to the olm and the sites' newts together.
export const handleOlmPunchMessage: MessageHandler = async (context) => {
    const olm = context.client as Olm;

    if (!olm?.clientId) {
        logger.warn("Punch message from an olm with no client");
        return;
    }

    const siteIds = parseSiteChainBatch(context.message.data)
        .siteIds.filter((siteId) => Number.isInteger(siteId))
        .slice(0, MAX_SITES);

    await punchRelayedPeers({ clientId: olm.clientId, siteIds });
};

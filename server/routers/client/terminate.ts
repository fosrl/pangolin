import { disconnectClient, sendToClient } from "#dynamic/routers/ws";
import { db, olms } from "@server/db";
import { eq } from "drizzle-orm";
import logger from "@server/logger";
import { OlmErrorCodes, type OlmErrorPayload } from "../olm/error";

export type OlmErrorCode = (typeof OlmErrorCodes)[keyof typeof OlmErrorCodes];

export async function sendTerminateClient(
    clientId: number,
    error: OlmErrorPayload,
    olmId?: string | null
) {
    if (!olmId) {
        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.clientId, clientId))
            .limit(1);
        if (!olm) {
            throw new Error(`Olm with ID ${clientId} not found`);
        }
        olmId = olm.olmId;
    }

    await sendToClient(olmId, {
        type: `olm/terminate`,
        data: {
            code: error.code,
            message: error.message,
            checks: error.checks
        }
    });
}

/**
 * Tells the olm why it is being kicked, then closes its websocket so it
 * does not linger connected until the offline checker notices.
 */
export async function terminateOlm(
    clientId: number,
    olmId: string,
    error: OlmErrorPayload
) {
    try {
        await sendTerminateClient(clientId, error, olmId);
        // wait a moment to ensure the message is sent
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await disconnectClient(olmId);
    } catch (err) {
        logger.error(`Error terminating olm ${olmId}`, { error: err });
    }
}

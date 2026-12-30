import { logsDb, statusHistory } from "@server/db";
import logger from "@server/logger";
import { withRetry } from "@server/lib/dbRetry";
import { invalidateStatusHistoryCache } from "@server/lib/statusHistory";
import { AlertTransaction, runAfterCommit } from "./alertTransaction";

/**
 * Add a row to the status history once `tx` commits. Rows are only written
 * when a status changes, so a lost one leaves the history wrong until the next
 * change: retry it, and don't let a failure stop the alerts.
 */
export async function recordStatusHistory(
    entityType: "site" | "health_check" | "resource",
    entityId: number,
    orgId: string,
    status: string,
    tx?: AlertTransaction
): Promise<void> {
    const timestamp = Math.floor(Date.now() / 1000);

    await runAfterCommit(tx, async () => {
        try {
            await withRetry(
                () =>
                    logsDb.insert(statusHistory).values({
                        entityType,
                        entityId,
                        orgId,
                        status,
                        timestamp
                    }),
                "recordStatusHistory"
            );
            await invalidateStatusHistoryCache(entityType, entityId);
        } catch (error) {
            logger.error(
                `Failed to record status "${status}" for ${entityType} ${entityId}`,
                error
            );
        }
    });
}

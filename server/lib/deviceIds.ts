import { db, newts, olms, remoteExitNodes } from "@server/db";
import { eq } from "drizzle-orm";

/**
 * Whether a newt, olm or remote exit node already uses this ID. The three share
 * one ID space: messages are routed to sockets by ID alone, so an olm created
 * with a newt's ID would receive that newt's messages. Check this before storing
 * an ID that the caller chose.
 */
export async function isDeviceIdTaken(id: string): Promise<boolean> {
    const found = await Promise.all([
        db
            .select({ id: newts.newtId })
            .from(newts)
            .where(eq(newts.newtId, id))
            .limit(1),
        db
            .select({ id: olms.olmId })
            .from(olms)
            .where(eq(olms.olmId, id))
            .limit(1),
        db
            .select({ id: remoteExitNodes.remoteExitNodeId })
            .from(remoteExitNodes)
            .where(eq(remoteExitNodes.remoteExitNodeId, id))
            .limit(1)
    ]);
    return found.some((rows) => rows.length > 0);
}

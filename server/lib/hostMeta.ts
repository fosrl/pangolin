import { db, HostMeta } from "@server/db";
import { hostMeta } from "@server/db";
import { v4 as uuidv4 } from "uuid";
import { eq } from "drizzle-orm";

let gotHostMeta: HostMeta | undefined;

export async function setHostMeta() {
    const [existing] = await db.select().from(hostMeta).limit(1);

    if (existing && existing.hostMetaId) {
        return;
    }

    const id = uuidv4();

    await db
        .insert(hostMeta)
        .values({ hostMetaId: id, createdAt: new Date().getTime() });
}

export async function claimStartupTelemetrySlot(
    minIntervalMs: number
): Promise<boolean> {
    const [meta] = await db.select().from(hostMeta).limit(1);
    if (!meta) {
        return false;
    }

    const now = Date.now();
    const last = meta.lastStartupTelemetryAt;
    // A timestamp in the future means the clock moved back: don't wait on it
    if (last && last <= now && now - last < minIntervalMs) {
        return false;
    }

    await db
        .update(hostMeta)
        .set({ lastStartupTelemetryAt: now })
        .where(eq(hostMeta.hostMetaId, meta.hostMetaId));

    return true;
}

export async function getHostMeta() {
    if (gotHostMeta) {
        return gotHostMeta;
    }
    const [meta] = await db.select().from(hostMeta).limit(1);
    gotHostMeta = meta;
    return meta;
}

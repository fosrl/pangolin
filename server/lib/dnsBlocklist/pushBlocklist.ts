import { db, Olm, roleDnsBlocking } from "@server/db";
import { eq } from "drizzle-orm";
import { sendToClient } from "#dynamic/routers/ws";
import cache from "#dynamic/lib/cache";
import { supportsDnsBlocklist } from "@server/lib/clientVersionChecks";
import { EMPTY_BLOCKLIST, resolveBlocklistForOlm } from "./resolve";

// What each olm last received, so a push that would not change a device's list
// is not sent. Kept in the shared cache so any node can tell. An olm that has
// no entry (expired, or never sent) always gets the push, which is harmless.
const SENT_VERSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const sentVersionKey = (olmId: string) => `olm:dnsBlocklist:version:${olmId}`;

/**
 * Sends an olm its blocklist if it differs from what it last received (always
 * on register). Called through server/lib/olmPolicies.ts.
 */
export async function sendBlocklist(
    olm: Olm,
    mode: "register" | "push"
): Promise<void> {
    if (!supportsDnsBlocklist(olm.version)) return;

    const resolved = await resolveBlocklistForOlm(olm);
    const key = sentVersionKey(olm.olmId);

    if (mode === "register") {
        // A fresh connection starts with no list and no query log. Nothing to
        // send if there is nothing to block or log, but record that so later
        // pushes can tell.
        if (
            resolved === EMPTY_BLOCKLIST ||
            (!resolved.compressed &&
                !resolved.pageCompressed &&
                !resolved.logQueries)
        ) {
            await cache.set(key, "", SENT_VERSION_TTL_SECONDS);
            return;
        }
    } else {
        const last = await cache.get<string>(key);
        if (last !== undefined && last !== null && last === resolved.version) {
            return; // the device already has exactly this list
        }
    }

    const sent = await sendToClient(
        olm.olmId,
        {
            type: "olm/dns/blocklist",
            data: {
                version: resolved.version,
                // already compressed, so the websocket frame is not
                compressed: resolved.compressed,
                // only sent to olms that support the block page
                ...(resolved.pageCompressed
                    ? {
                          pageCompressed: resolved.pageCompressed,
                          pageUrl: resolved.pageUrl
                      }
                    : {}),
                // only sent to olms that support allow lists
                ...(resolved.allowCompressed
                    ? { allowCompressed: resolved.allowCompressed }
                    : {}),
                logQueries: resolved.logQueries
            }
        },
        { compress: false }
    );

    if (sent) {
        await cache.set(key, resolved.version, SENT_VERSION_TTL_SECONDS);
    } else {
        // Not connected; it gets its list when it registers.
        await cache.del(key);
    }
}

/** Orgs that have at least one role with DNS blocking turned on. */
export async function getOrgIdsWithDnsBlocking(): Promise<string[]> {
    const rows = await db
        .selectDistinct({ orgId: roleDnsBlocking.orgId })
        .from(roleDnsBlocking)
        .where(eq(roleDnsBlocking.enabled, true));
    return rows.map((r) => r.orgId);
}

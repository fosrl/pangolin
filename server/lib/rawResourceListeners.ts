// A raw (TCP/UDP) resource is served by listeners that Newt opens for its
// targets. Disabling the resource has to close them, and enabling it has to
// open them again on new listen ports, because older Newts cannot rebind a
// port they have just closed.
import {
    db,
    newts,
    primaryDb,
    resources,
    sites,
    Target,
    targets,
    Transaction
} from "@server/db";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import logger from "@server/logger";
import { addTargets, removeTargets } from "@server/routers/newt/targets";
import { pickPort } from "@server/routers/target/helpers";
import { isRawMode } from "./rawResourceRules";

export type ListenerChange = {
    resourceId: number;
    protocol: "tcp" | "udp";
} & (
    | { action: "open" }
    // as they were when disabled, in case the same transaction edits them
    | { action: "close"; targets: Target[] }
);

/**
 * Sets a raw resource's enabled flag. Returns a change only for the caller
 * that actually flipped it, so repeating a request does nothing. Publish the
 * change after the transaction commits.
 */
export async function setRawResourceEnabled(
    trx: Transaction | typeof db,
    resourceId: number,
    enabled: boolean
): Promise<ListenerChange | undefined> {
    const [flipped] = await trx
        .update(resources)
        .set({ enabled })
        .where(
            and(
                eq(resources.resourceId, resourceId),
                ne(resources.enabled, enabled)
            )
        )
        .returning();

    if (!flipped || !isRawMode(flipped.mode)) {
        return;
    }

    if (enabled) {
        const rows = await trx
            .select({ targetId: targets.targetId, siteId: targets.siteId })
            .from(targets)
            .innerJoin(sites, eq(targets.siteId, sites.siteId))
            .where(
                and(eq(targets.resourceId, resourceId), eq(sites.type, "newt"))
            );

        for (const { targetId, siteId } of rows) {
            const { internalPort } = await pickPort(siteId, trx);
            await trx
                .update(targets)
                .set({ internalPort })
                .where(eq(targets.targetId, targetId));
        }
    }

    const change = { resourceId, protocol: flipped.mode };
    if (enabled) {
        return { ...change, action: "open" };
    }
    return {
        ...change,
        action: "close",
        targets: await trx
            .select()
            .from(targets)
            .where(eq(targets.resourceId, resourceId))
    };
}

/**
 * Tells each site's Newt to open or close the resource's listeners. Failures
 * are only logged: the change is already committed, and the bumped config
 * version makes Newt sync on its next ping.
 */
export async function publishListenerChange(
    change: ListenerChange,
    messenger = { addTargets, removeTargets }
): Promise<void> {
    const { resourceId, protocol, action } = change;
    // the primary: a lagging replica would still have the old ports
    const affected =
        change.action === "close"
            ? change.targets
            : // nothing if a disable has committed since the enable
              (
                  await primaryDb
                      .select({ target: targets })
                      .from(targets)
                      .innerJoin(
                          resources,
                          eq(targets.resourceId, resources.resourceId)
                      )
                      .where(
                          and(
                              eq(targets.resourceId, resourceId),
                              eq(targets.enabled, true),
                              eq(resources.enabled, true)
                          )
                      )
              ).map((row) => row.target);
    if (affected.length === 0) {
        return;
    }

    const siteNewts = await primaryDb
        .select({ siteId: sites.siteId, newt: newts })
        .from(sites)
        .innerJoin(newts, eq(sites.siteId, newts.siteId))
        .where(
            and(
                inArray(
                    sites.siteId,
                    affected.map((t) => t.siteId)
                ),
                eq(sites.type, "newt"),
                isNotNull(sites.pubKey)
            )
        );

    const byNewt = new Map<
        string,
        { version: string | null; list: Target[] }
    >();
    for (const { siteId, newt } of siteNewts) {
        byNewt.set(newt.newtId, {
            version: newt.version,
            list: affected.filter((t) => t.siteId === siteId)
        });
    }

    const send =
        action === "open" ? messenger.addTargets : messenger.removeTargets;

    for (const [newtId, { version, list }] of byNewt) {
        try {
            await send(newtId, list, [], protocol, version);
        } catch (error) {
            logger.error(
                `Failed to ${action} listeners of resource ${resourceId} on newt ${newtId}: ${error}`
            );
        }
    }
}

import {
    db,
    Olm,
    olms,
    clients,
    userOrgRoles,
    clientOrgRoles
} from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import logger from "@server/logger";
import { sendBlocklist } from "@server/lib/dnsBlocklist/pushBlocklist";
import { sendAiPolicy } from "#dynamic/lib/aiGovernance/pushAiPolicy";

// Role-based policies pushed to olm over the websocket: the DNS blocklist and
// the AI app governance policy. Each sender resolves what an olm should run,
// skips the send when the olm already has it, and records what it sent. Every
// change that can affect a device's roles or lists pushes all of them, so a
// call site does not need to know which policies care.

export type OlmPolicySendMode = "register" | "push";
type PolicySender = (olm: Olm, mode: OlmPolicySendMode) => Promise<void>;

const SENDERS: { name: string; send: PolicySender }[] = [
    { name: "DNS blocklist", send: sendBlocklist },
    { name: "AI policy", send: sendAiPolicy }
];

// Bursts of changes (editing a list, adding several users to a role) are
// coalesced, and sends are limited in parallelism because a payload for a large
// list can be a few hundred KB.
const PUSH_DEBOUNCE_MS = 2000;
const PUSH_CONCURRENCY = 5;

async function sendAll(olm: Olm, mode: OlmPolicySendMode): Promise<void> {
    for (const sender of SENDERS) {
        try {
            await sender.send(olm, mode);
        } catch (error) {
            logger.error(
                `Failed to send ${sender.name} to olm ${olm.olmId}:`,
                error
            );
        }
    }
}

/**
 * Sends an olm its policies right after it registers. Never throws, so it
 * cannot disturb the register flow.
 */
export async function sendPoliciesToOlm(olm: Olm): Promise<void> {
    await sendAll(olm, "register");
}

const pendingOlmIds = new Set<string>();
let flushTimer: NodeJS.Timeout | null = null;

function schedulePush(olmIds: string[]) {
    if (olmIds.length === 0) return;
    for (const id of olmIds) pendingOlmIds.add(id);
    if (flushTimer) return;

    flushTimer = setTimeout(() => {
        flushTimer = null;
        const ids = [...pendingOlmIds];
        pendingOlmIds.clear();
        processPushes(ids).catch((error) =>
            logger.error("Failed to push olm policies:", error)
        );
    }, PUSH_DEBOUNCE_MS);
    flushTimer.unref();
}

async function processPushes(olmIds: string[]) {
    for (let i = 0; i < olmIds.length; i += PUSH_CONCURRENCY) {
        const chunk = olmIds.slice(i, i + PUSH_CONCURRENCY);
        const rows = await db
            .select()
            .from(olms)
            .where(inArray(olms.olmId, chunk));
        await Promise.all(rows.map((olm) => sendAll(olm, "push")));
    }
}

/** Pushes to every olm whose user or client has one of these roles. */
export async function pushPoliciesForRoles(
    orgId: string,
    roleIds: number[]
): Promise<void> {
    try {
        if (roleIds.length === 0) return;

        // user devices: users holding the role, connected to this org
        const userDevices = await db
            .select({ olmId: olms.olmId })
            .from(userOrgRoles)
            .innerJoin(olms, eq(olms.userId, userOrgRoles.userId))
            .innerJoin(clients, eq(clients.clientId, olms.clientId))
            .where(
                and(
                    inArray(userOrgRoles.roleId, roleIds),
                    eq(userOrgRoles.orgId, orgId),
                    eq(clients.orgId, orgId)
                )
            );

        // machine devices: clients holding the role
        const machineDevices = await db
            .select({ olmId: olms.olmId })
            .from(clientOrgRoles)
            .innerJoin(olms, eq(olms.clientId, clientOrgRoles.clientId))
            .where(
                and(
                    inArray(clientOrgRoles.roleId, roleIds),
                    eq(clientOrgRoles.orgId, orgId)
                )
            );

        schedulePush([
            ...new Set([
                ...userDevices.map((r) => r.olmId),
                ...machineDevices.map((r) => r.olmId)
            ])
        ]);
    } catch (error) {
        logger.error("Failed to find olms for policy push:", error);
    }
}

/** Pushes to one user's devices in an org (their roles changed). */
export async function pushPoliciesForUser(
    orgId: string,
    userId: string
): Promise<void> {
    try {
        const devices = await db
            .select({ olmId: olms.olmId })
            .from(olms)
            .innerJoin(clients, eq(clients.clientId, olms.clientId))
            .where(and(eq(olms.userId, userId), eq(clients.orgId, orgId)));
        schedulePush(devices.map((r) => r.olmId));
    } catch (error) {
        logger.error("Failed to find olms for policy push:", error);
    }
}

/** Pushes to the devices of these clients (their roles or access changed). */
export async function pushPoliciesForClients(
    clientIds: number[]
): Promise<void> {
    try {
        if (clientIds.length === 0) return;
        const devices = await db
            .select({ olmId: olms.olmId })
            .from(olms)
            .where(inArray(olms.clientId, clientIds));
        schedulePush(devices.map((r) => r.olmId));
    } catch (error) {
        logger.error("Failed to find olms for policy push:", error);
    }
}

/** Pushes to a machine client's device (its roles changed). */
export async function pushPoliciesForClient(clientId: number): Promise<void> {
    await pushPoliciesForClients([clientId]);
}

/** Pushes to every device in an org. */
export async function pushPoliciesForOrg(orgId: string): Promise<void> {
    try {
        const devices = await db
            .select({ olmId: olms.olmId })
            .from(olms)
            .innerJoin(clients, eq(clients.clientId, olms.clientId))
            .where(eq(clients.orgId, orgId));
        schedulePush(devices.map((r) => r.olmId));
    } catch (error) {
        logger.error("Failed to find olms for policy push:", error);
    }
}

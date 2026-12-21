// What a role does with each AI app, and how that maps onto AI app lists.
//
// The role page sets a state per app (block, guard on the device, or guard
// and route through the role's gateway). The lists stay the storage: each
// role gets its own block list and up to two regulate lists (routing "device"
// and routing "gateway"). A list only this role selects is the role's own and
// is reused or deleted; a list other roles also select (made before the role
// page managed lists) is only unlinked, and its apps carry over into the
// role's own lists. No database access here; roleAiGovernance.ts applies the
// plan.

import { parseListApps } from "./lists";

export type RoleAiAppState = "block" | "guard" | "gateway";
export const ROLE_AI_APP_STATES = ["block", "guard", "gateway"] as const;

/** The list fields this module reads. */
export type RoleList = {
    aiAppListId: number;
    mode: string;
    apps: string;
    routing: string;
    gatewaySiteResourceId: number | null;
    /** How many roles select the list, this one included. */
    roleCount: number;
};

export type RoleApps = {
    /** App id to state. Apps left out are not governed. */
    apps: Record<string, RoleAiAppState>;
    /** Gateway the "gateway" apps go through. */
    gatewaySiteResourceId: number | null;
};

function kindOf(list: Pick<RoleList, "mode" | "routing">): RoleAiAppState {
    if (list.mode !== "regulate") return "block";
    return list.routing === "gateway" ? "gateway" : "guard";
}

// Block beats routing through the gateway, which beats guarding on the device.
const PRECEDENCE: Record<RoleAiAppState, number> = {
    block: 3,
    gateway: 2,
    guard: 1
};

/** The per-app states of the lists a role selects. */
export function roleAppsFromLists(lists: RoleList[]): RoleApps {
    const sorted = [...lists].sort((a, b) => a.aiAppListId - b.aiAppListId);
    const apps: Record<string, RoleAiAppState> = {};
    let gatewaySiteResourceId: number | null = null;
    for (const list of sorted) {
        const kind = kindOf(list);
        if (
            kind === "gateway" &&
            gatewaySiteResourceId === null &&
            list.gatewaySiteResourceId !== null
        ) {
            gatewaySiteResourceId = list.gatewaySiteResourceId;
        }
        for (const appId of parseListApps(list.apps)) {
            const current = apps[appId];
            if (!current || PRECEDENCE[kind] > PRECEDENCE[current]) {
                apps[appId] = kind;
            }
        }
    }
    return { apps, gatewaySiteResourceId };
}

export type RoleListPlan = {
    /** Lists of the role to give new apps (and, for gateway, a gateway). */
    update: {
        aiAppListId: number;
        apps: string[];
        gatewaySiteResourceId: number | null;
    }[];
    /** Lists to create and select for the role. */
    create: {
        kind: RoleAiAppState;
        apps: string[];
        gatewaySiteResourceId: number | null;
    }[];
    /** The role's own lists it no longer needs. */
    remove: number[];
    /** Lists other roles also use, to stop selecting for this role. */
    unlink: number[];
};

/**
 * How to change the role's lists so they hold `desired`. Reuses the role's
 * own list of each kind (the lowest id when there are several), creates one
 * when there is none, and drops the rest.
 */
export function planRoleLists(
    current: RoleList[],
    desired: RoleApps
): RoleListPlan {
    const sorted = [...current].sort((a, b) => a.aiAppListId - b.aiAppListId);
    const plan: RoleListPlan = {
        update: [],
        create: [],
        remove: [],
        unlink: []
    };

    for (const list of sorted) {
        if (list.roleCount > 1) plan.unlink.push(list.aiAppListId);
    }

    for (const kind of ROLE_AI_APP_STATES) {
        const apps = Object.entries(desired.apps)
            .filter(([, state]) => state === kind)
            .map(([appId]) => appId)
            .sort();
        const gatewaySiteResourceId =
            kind === "gateway" ? desired.gatewaySiteResourceId : null;
        const own = sorted.filter(
            (l) => l.roleCount <= 1 && kindOf(l) === kind
        );
        const [keep, ...extra] = own;
        plan.remove.push(...extra.map((l) => l.aiAppListId));

        if (apps.length === 0) {
            if (keep) plan.remove.push(keep.aiAppListId);
            continue;
        }
        if (keep) {
            plan.update.push({
                aiAppListId: keep.aiAppListId,
                apps,
                gatewaySiteResourceId
            });
        } else {
            plan.create.push({ kind, apps, gatewaySiteResourceId });
        }
    }

    return plan;
}

/** The mode and routing of a list holding apps in this state. */
export function listSettingsFor(kind: RoleAiAppState): {
    mode: "block" | "regulate";
    routing: "device" | "gateway";
} {
    if (kind === "block") return { mode: "block", routing: "device" };
    return {
        mode: "regulate",
        routing: kind === "gateway" ? "gateway" : "device"
    };
}

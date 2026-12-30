// Pure policy building for AI app governance, kept apart from the database so
// it can be tested on its own. resolve.ts loads the inputs.
//
// Blocking apps is open source and works in every build. Regulating them
// (guardrails, gateway routing, approvals) is built by
// #dynamic/lib/aiGovernance/regulation and handed to assemblePolicyApps.

import {
    AI_APP_CATALOG,
    type AiAppDefinition,
    type AiAppMatcher,
    type AiAppUpstreamRoute,
    type AiGuardrailAction,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import { parseListApps } from "./lists";

/**
 * What olm does with an app's requests:
 * - allow: pass through untouched. Only sent for apps that share a host with
 *   a governed app, so olm can tell their requests apart.
 * - block: blocked by a block list, or approval needed on a machine client.
 * - regulate: guardrails apply, and the request may go to the gateway.
 * - request: needs approval and the user has not asked yet. olm sends
 *   olm/ai/approval/request on first use and blocks the request as pending.
 * - pending: approval asked for, not decided yet. Blocked.
 * - denied: an admin denied the approval. Blocked.
 */
export type AiPolicyAppAction =
    "allow" | "block" | "regulate" | "request" | "pending" | "denied";

export type AiPolicyRegexRule = AiRegexRule & {
    /** Extra check on each match (see AiPiiDefinition.validate). */
    validate?: "card";
};

export type AiPolicyGuardrails = {
    /** Secrets detection, when any list regulating the app turns it on. */
    secrets: { action: AiGuardrailAction } | null;
    regex: AiPolicyRegexRule[];
};

export type AiPolicyApp = {
    id: string;
    name: string;
    matchers: AiAppMatcher[];
    action: AiPolicyAppAction;
    guardrails?: AiPolicyGuardrails;
    /** Path patterns of the requests the guardrails run on. */
    inspectPaths?: string[];
    /** Send these provider API requests to the gateway instead. */
    upstream?: { url: string; routes: AiAppUpstreamRoute[] };
};

/** What the regulation side decided for a regulated app. */
export type RegulatedApp = Omit<AiPolicyApp, "id" | "name" | "matchers">;

/** The fields of an AI app list the policy depends on. */
export type PolicyList = {
    aiAppListId: number;
    mode: string;
    apps: string;
    routing: string;
    gatewaySiteResourceId: number | null;
};

/**
 * The fields of an aiGuardrails row the policy depends on. A device gets the
 * merged guardrails of its user's roles on every app those roles regulate.
 */
export type PolicyGuardrail = {
    secretsEnabled: boolean;
    secretsAction: AiGuardrailAction;
    piiDetectors: string;
    regexRules: string;
};

/** One list selected by one role with AI governance enabled. */
export type RoleListRow = {
    roleId: number;
    requireApproval: boolean;
    list: PolicyList;
};

export type CollectedLists = {
    blocked: Set<string>;
    /** App id to the regulate lists it is on, in list id order. */
    regulated: Map<string, PolicyList[]>;
    /** Regulated apps that a role requiring approval regulates. */
    needsApproval: Set<string>;
    /** Gateway site resources the regulate lists route through. */
    gatewayIds: number[];
};

/** Sorts the role's lists into blocked and regulated apps. */
export function collectLists(rows: RoleListRow[]): CollectedLists {
    // Lists in id order, so the first gateway that applies is stable.
    const sorted = [...rows].sort(
        (a, b) => a.list.aiAppListId - b.list.aiAppListId
    );

    const blocked = new Set<string>();
    const regulated = new Map<string, PolicyList[]>();
    const needsApproval = new Set<string>();
    const gatewayIds = new Set<number>();

    for (const { requireApproval, list } of sorted) {
        const isRegulate = list.mode === "regulate";
        if (
            isRegulate &&
            list.routing === "gateway" &&
            list.gatewaySiteResourceId != null
        ) {
            gatewayIds.add(list.gatewaySiteResourceId);
        }
        for (const appId of parseListApps(list.apps)) {
            if (!isRegulate) {
                blocked.add(appId);
                continue;
            }
            const lists = regulated.get(appId) ?? [];
            if (!lists.some((l) => l.aiAppListId === list.aiAppListId)) {
                lists.push(list);
            }
            regulated.set(appId, lists);
            if (requireApproval) needsApproval.add(appId);
        }
    }

    return {
        blocked,
        regulated,
        needsApproval,
        gatewayIds: [...gatewayIds]
    };
}

function hostsOf(app: Pick<AiAppDefinition, "matchers">): string[] {
    return app.matchers.flatMap((m) => m.hosts);
}

function hostCovers(pattern: string, host: string): boolean {
    return pattern.startsWith("*.")
        ? host.endsWith(pattern.slice(1))
        : host === pattern;
}

/**
 * The app without the hosts in `blockedHosts`. Olm gives a request to the
 * first app that matches it, so without this an app that also uses a blocked
 * app's host (OpenCode on api.deepseek.com) would get around the block.
 */
function withoutHosts(
    app: AiAppDefinition,
    blockedHosts: string[]
): AiAppDefinition {
    if (blockedHosts.length === 0) return app;
    const matchers = app.matchers
        .map((m) => ({
            ...m,
            hosts: m.hosts.filter(
                (host) => !blockedHosts.some((b) => hostCovers(b, host))
            )
        }))
        .filter((m) => m.hosts.length > 0);
    return { ...app, matchers };
}

/**
 * The apps of an olm's policy, in catalog order. Blocked apps beat regulated
 * ones. Apps on no list are left out, except that apps sharing a host with a
 * governed app are sent as "allow" so olm can tell their requests apart.
 * Blocking an app that is recognised by its hosts alone blocks those hosts for
 * every app.
 *
 * @param regulated What regulation decided for each regulated app. Empty
 * when the org can't regulate apps.
 */
export function assemblePolicyApps(
    blocked: Set<string>,
    regulated: Map<string, RegulatedApp>
): AiPolicyApp[] {
    const governed = (id: string) => blocked.has(id) || regulated.has(id);

    const governedHosts = new Set<string>();
    for (const app of AI_APP_CATALOG) {
        if (governed(app.id)) {
            for (const host of hostsOf(app)) governedHosts.add(host);
        }
    }
    if (governedHosts.size === 0) return [];

    const blockedHosts = AI_APP_CATALOG.filter(
        (app) => blocked.has(app.id) && app.inspectPaths.length === 0
    ).flatMap(hostsOf);

    const apps: AiPolicyApp[] = [];
    for (const definition of AI_APP_CATALOG) {
        const app = blocked.has(definition.id)
            ? definition
            : withoutHosts(definition, blockedHosts);
        if (app.matchers.length === 0) continue;
        const base = { id: app.id, name: app.name, matchers: app.matchers };
        if (blocked.has(app.id)) {
            apps.push({ ...base, action: "block" });
            continue;
        }
        const entry = regulated.get(app.id);
        if (entry) {
            apps.push({ ...base, ...entry });
            continue;
        }
        if (hostsOf(app).some((h) => governedHosts.has(h))) {
            apps.push({ ...base, action: "allow" });
        }
    }
    return apps;
}

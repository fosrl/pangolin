import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
    aiAppLists,
    aiGuardrails,
    clients,
    db,
    Olm,
    roleAiAppLists,
    roleAiGovernance
} from "@server/db";
import {
    getBlockPageUrl,
    getRoleIdsForOlm
} from "@server/lib/dnsBlocklist/resolve";
import { resolveRegulatedApps } from "#dynamic/lib/aiGovernance/regulation";
import { getAiGovernanceLogRetentionDays } from "#dynamic/lib/aiGovernance/logs";
import { assemblePolicyApps, collectLists, type AiPolicyApp } from "./policy";

export type {
    AiPolicyApp,
    AiPolicyAppAction,
    AiPolicyGuardrails,
    AiPolicyRegexRule
} from "./policy";

export type ResolvedAiPolicy = {
    /** Changes whenever anything below changes; "" for an empty policy. */
    version: string;
    /** In catalog order, which is the order olm tries them in. */
    apps: AiPolicyApp[];
    /** Block page olm redirects browsers to, without parameters. */
    pageUrl: string;
    /** Whether olm reports governance events for the log. */
    logEvents: boolean;
};

export const EMPTY_AI_POLICY: ResolvedAiPolicy = {
    version: "",
    apps: [],
    pageUrl: "",
    logEvents: false
};

/**
 * Computes the AI app policy an olm enforces from the enabled AI governance
 * settings of its roles. Block lists apply in every build; regulate lists
 * only where the org may regulate apps. Regulated apps get the merged
 * guardrails of all of the olm's roles.
 */
export async function resolveAiPolicyForOlm(
    olm: Olm
): Promise<ResolvedAiPolicy> {
    if (!olm.clientId) return EMPTY_AI_POLICY;

    const [client] = await db
        .select({ orgId: clients.orgId })
        .from(clients)
        .where(eq(clients.clientId, olm.clientId))
        .limit(1);
    if (!client) return EMPTY_AI_POLICY;
    const orgId = client.orgId;

    const roleIds = await getRoleIdsForOlm(olm, orgId);
    if (roleIds.length === 0) return EMPTY_AI_POLICY;

    const rows = await db
        .select({
            roleId: roleAiGovernance.roleId,
            requireApproval: roleAiGovernance.requireApproval,
            list: {
                aiAppListId: aiAppLists.aiAppListId,
                mode: aiAppLists.mode,
                apps: aiAppLists.apps,
                routing: aiAppLists.routing,
                gatewaySiteResourceId: aiAppLists.gatewaySiteResourceId
            }
        })
        .from(roleAiGovernance)
        .innerJoin(
            roleAiAppLists,
            eq(roleAiAppLists.roleId, roleAiGovernance.roleId)
        )
        .innerJoin(
            aiAppLists,
            eq(aiAppLists.aiAppListId, roleAiAppLists.aiAppListId)
        )
        .where(
            and(
                inArray(roleAiGovernance.roleId, roleIds),
                eq(roleAiGovernance.enabled, true),
                eq(aiAppLists.orgId, orgId)
            )
        );
    if (rows.length === 0) return EMPTY_AI_POLICY;

    const collected = collectLists(rows);
    // Devices only enforce role guardrails. Guardrails on providers, models,
    // resources and keys are for the AI gateway.
    const guardrails =
        collected.regulated.size === 0
            ? []
            : await db
                  .select({
                      secretsEnabled: aiGuardrails.secretsEnabled,
                      secretsAction: aiGuardrails.secretsAction,
                      piiDetectors: aiGuardrails.piiDetectors,
                      regexRules: aiGuardrails.regexRules
                  })
                  .from(aiGuardrails)
                  .where(
                      and(
                          inArray(aiGuardrails.roleId, roleIds),
                          eq(aiGuardrails.orgId, orgId),
                          eq(aiGuardrails.enabled, true)
                      )
                  )
                  .orderBy(aiGuardrails.guardrailId);
    const regulated = await resolveRegulatedApps(
        olm,
        orgId,
        collected,
        guardrails
    );
    const apps = assemblePolicyApps(collected.blocked, regulated);
    if (apps.length === 0) return EMPTY_AI_POLICY;

    const policy = {
        apps,
        pageUrl: getBlockPageUrl(orgId),
        logEvents: (await getAiGovernanceLogRetentionDays(orgId)) !== 0
    };
    const version = createHash("sha256")
        .update(JSON.stringify(policy))
        .digest("hex")
        .slice(0, 16);

    return { version, ...policy };
}

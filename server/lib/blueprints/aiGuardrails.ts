import { eq } from "drizzle-orm";
import { aiGuardrails, type AiGuardrail, Transaction } from "@server/db";
import { checkAiGuardrailSettings } from "#dynamic/lib/aiGovernance/regulation";
import {
    parsePiiDetectors,
    parseRegexRules
} from "@server/lib/aiGovernance/guardrails";
import type { BlueprintAiGuardrails } from "./types";

type SyncAiGuardrailsInput = {
    orgId: string;
    trx: Transaction;
    guardrails: BlueprintAiGuardrails | undefined;
} & (
    | { scope: "public"; resourceId: number }
    | { scope: "site"; siteResourceId: number }
);

/**
 * Fully declarative, like syncAiBudgets: makes the resource's or site
 * resource's guardrails match the blueprint, removing them when the
 * blueprint leaves 'ai-guardrails' out.
 */
export async function syncAiGuardrails(
    input: SyncAiGuardrailsInput
): Promise<void> {
    const { orgId, trx, guardrails } = input;
    const scopeCondition =
        input.scope === "public"
            ? eq(aiGuardrails.resourceId, input.resourceId)
            : eq(aiGuardrails.siteResourceId, input.siteResourceId);

    if (!guardrails) {
        await trx.delete(aiGuardrails).where(scopeCondition);
        return;
    }

    const secretsEnabled = guardrails.secrets?.enabled ?? false;
    const licenseError = await checkAiGuardrailSettings(orgId, {
        secretsEnabled
    });
    if (licenseError) {
        throw new Error(`'ai-guardrails': ${licenseError}`);
    }

    const values = {
        secretsEnabled,
        secretsAction: guardrails.secrets?.action ?? "block",
        piiDetectors: JSON.stringify(
            guardrails.pii.map((d) => ({
                type: d.type,
                action: d.action,
                ...(d.pattern !== undefined ? { pattern: d.pattern } : {}),
                ...(d["allowed-values"]?.length
                    ? { allowedValues: d["allowed-values"] }
                    : {})
            }))
        ),
        regexRules: JSON.stringify(
            guardrails.regex.map((r) => ({
                name: r.name,
                pattern: r.pattern,
                flags: r.flags,
                action: r.action,
                redactionStrategy: r["redaction-strategy"],
                entityType: r["entity-type"],
                allowedValues: r["allowed-values"]
            }))
        ),
        enabled: guardrails.enabled,
        updatedAt: Date.now()
    };

    const [existing] = await trx
        .select({ guardrailId: aiGuardrails.guardrailId })
        .from(aiGuardrails)
        .where(scopeCondition)
        .limit(1);

    if (existing) {
        await trx
            .update(aiGuardrails)
            .set(values)
            .where(eq(aiGuardrails.guardrailId, existing.guardrailId));
    } else {
        await trx.insert(aiGuardrails).values({
            orgId,
            resourceId: input.scope === "public" ? input.resourceId : null,
            siteResourceId:
                input.scope === "site" ? input.siteResourceId : null,
            ...values,
            createdAt: values.updatedAt
        });
    }
}

/** A guardrail row as the blueprint 'ai-guardrails' block, for export. */
export function toBlueprintAiGuardrails(
    row: AiGuardrail
): Record<string, unknown> {
    const config: Record<string, unknown> = {};
    if (!row.enabled) config.enabled = false;
    if (row.secretsEnabled) {
        config.secrets = { action: row.secretsAction };
    }
    const pii = parsePiiDetectors(row.piiDetectors);
    if (pii.length > 0) {
        config.pii = pii.map((d) => ({
            type: d.type,
            action: d.action,
            ...(d.pattern !== undefined ? { pattern: d.pattern } : {}),
            ...(d.allowedValues?.length
                ? { "allowed-values": d.allowedValues }
                : {})
        }));
    }
    const regex = parseRegexRules(row.regexRules);
    if (regex.length > 0) {
        config.regex = regex.map((r) => ({
            name: r.name,
            pattern: r.pattern,
            ...(r.flags ? { flags: r.flags } : {}),
            action: r.action,
            ...(r.redactionStrategy !== "replace"
                ? { "redaction-strategy": r.redactionStrategy }
                : {}),
            ...(r.entityType ? { "entity-type": r.entityType } : {}),
            ...(r.allowedValues.length
                ? { "allowed-values": r.allowedValues }
                : {})
        }));
    }
    return config;
}

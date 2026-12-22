import type { Olm } from "@server/db";
import type { CollectedLists, PolicyGuardrail, RegulatedApp } from "./policy";

// Regulating AI apps (guardrails, gateway routing, approvals) is an
// enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/regulation.ts: blocking works, regulated
// apps and guardrails can't be saved and are ignored.

export async function resolveRegulatedApps(
    olm: Olm,
    orgId: string,
    collected: CollectedLists,
    guardrails: PolicyGuardrail[]
): Promise<Map<string, RegulatedApp>> {
    return new Map();
}

export type RegulateListSettings = {
    routing: "device" | "gateway";
    gatewaySiteResourceId: number | null;
};

export async function checkRegulateListSettings(
    orgId: string,
    settings: RegulateListSettings
): Promise<string | null> {
    return "Regulating AI apps requires a license or subscription";
}

export type AiGuardrailSettings = {
    secretsEnabled: boolean;
};

export async function checkAiGuardrailSettings(
    orgId: string,
    settings: AiGuardrailSettings
): Promise<string | null> {
    return "AI guardrails require a license or subscription";
}

export async function checkAiAppApprovalSettings(
    orgId: string
): Promise<string | null> {
    return "Requiring approval for AI apps requires a license or subscription";
}

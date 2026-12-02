import type { Olm } from "@server/db";
import type { CollectedLists, RegulatedApp } from "./policy";

// Regulating AI apps (guardrails, gateway routing, approvals) is an
// enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/regulation.ts: blocking works, regulate
// lists can't be saved and are ignored.

export async function resolveRegulatedApps(
    olm: Olm,
    orgId: string,
    collected: CollectedLists
): Promise<Map<string, RegulatedApp>> {
    return new Map();
}

export type RegulateListSettings = {
    secretsEnabled: boolean;
    routing: "device" | "gateway";
    gatewaySiteResourceId: number | null;
};

export async function checkRegulateListSettings(
    orgId: string,
    settings: RegulateListSettings
): Promise<string | null> {
    return "Regulating AI apps requires a license or subscription";
}

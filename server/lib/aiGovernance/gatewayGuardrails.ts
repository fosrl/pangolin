import type { AiCapability } from "@server/lib/aiCapabilities";

// Guardrails are an enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/gatewayGuardrails.ts, which never finds
// anything.

/** What an AI gateway request is matched to guardrails by. */
export type GatewayGuardrailContext = {
    orgId: string;
    providerId: number;
    requestedModel: string;
    resourceId: number | null;
    siteResourceId: number | null;
    roleIds: number[];
    userId: string | null;
    /** Set when a machine client sent the request. Its roles apply too. */
    machineClientId: number | null;
    virtualApiKeyId: string | null;
    /** The gateway's host name, for the log. */
    host: string;
};

export type GatewayGuardrailResult = {
    /** Rules that block the request; empty when it may be sent. */
    blockedBy: string[];
};

/**
 * Checks a request body against the guardrails that apply to it. Redactions
 * are made in the body itself.
 */
export async function applyGatewayGuardrails(
    ctx: GatewayGuardrailContext,
    capability: AiCapability,
    body: unknown
): Promise<GatewayGuardrailResult> {
    return { blockedBy: [] };
}

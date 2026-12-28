import { z } from "zod";
import createHttpError, { type HttpError } from "http-errors";
import { build } from "@server/build";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { tierMatrix, type TierFeature } from "@server/lib/billing/tierMatrix";
import HttpCode from "@server/types/HttpCode";
import {
    paidFeatureMessage,
    paidFieldNote,
    paidFieldsMessage,
    planPaidFields,
    type PaidFieldMarker
} from "./paidFieldRules";

export type { PaidFieldMarker } from "./paidFieldRules";

/**
 * Paid fields are marked where a route defines its body schema, so the mark
 * can't drift from the field:
 *
 *     requireDeviceApproval: paidField(z.boolean().optional(), {
 *         feature: TierFeature.DeviceApprovals,
 *         label: "Device approvals",
 *         off: [false, null]
 *     }),
 *
 * The route then calls enforcePaidFields(orgId, body, bodySchema, current).
 * The mark also adds a note to the field's description, which reaches the
 * OpenAPI docs and the MCP tools built from the route.
 */
const paidFieldRegistry = z.registry<PaidFieldMarker>();

export function paidField<T extends z.ZodType>(
    schema: T,
    marker: PaidFieldMarker
): T {
    const note = paidFieldNote(marker.label);
    const described = schema.describe(
        schema.description ? `${schema.description} ${note}` : note
    ) as T;
    paidFieldRegistry.add(described, marker);
    return described;
}

function markerOf(schema: z.ZodType): PaidFieldMarker | undefined {
    // marked inside a wrapper (.optional(), .nullable(), .default()) too
    let s: any = schema;
    for (let depth = 0; s && depth < 6; depth++) {
        const marker = paidFieldRegistry.get(s);
        if (marker) return marker;
        s = s._zod?.def?.innerType;
    }
    return undefined;
}

function objectShape(schema: z.ZodType): Record<string, z.ZodType> {
    let s: any = schema;
    for (let depth = 0; s && depth < 6; depth++) {
        if (s.shape) return s.shape;
        const def = s._zod?.def;
        s = def?.in ?? def?.innerType ?? def?.schema;
    }
    return {};
}

/** A body schema's paid fields, by name. */
export function paidFieldsOf(
    schema: z.ZodType
): Record<string, PaidFieldMarker> {
    const fields: Record<string, PaidFieldMarker> = {};
    for (const [name, field] of Object.entries(objectShape(schema))) {
        const marker = markerOf(field);
        if (marker) fields[name] = marker;
    }
    return fields;
}

/**
 * Applies the paid-field rules (paidFieldRules.ts) to a parsed request body:
 * refuses the request when it would turn on or change a feature the org
 * isn't licensed for, and otherwise drops unlicensed fields that change
 * nothing. Mutates `body`. Returns a 403 to pass to next(), or null.
 */
export async function enforcePaidFields(
    orgId: string,
    body: Record<string, unknown>,
    schema: z.ZodType,
    current?: Record<string, unknown>
): Promise<HttpError | null> {
    const fields = paidFieldsOf(schema);
    const licensed = new Map<TierFeature, boolean>();
    for (const marker of Object.values(fields)) {
        if (!licensed.has(marker.feature)) {
            licensed.set(
                marker.feature,
                await isLicensedOrSubscribed(orgId, tierMatrix[marker.feature])
            );
        }
    }

    const plan = planPaidFields({
        body,
        fields,
        isLicensed: (feature) => licensed.get(feature) === true,
        current
    });
    if (plan.blocked.length > 0) {
        return createHttpError(
            HttpCode.FORBIDDEN,
            paidFieldsMessage(plan.blocked, build)
        );
    }
    for (const field of plan.drop) delete body[field];
    Object.assign(body, plan.force);
    return null;
}

/** A 403 for a paid feature a route checks itself (not a single field). */
export function paidFeatureError(label: string): HttpError {
    return createHttpError(
        HttpCode.FORBIDDEN,
        paidFeatureMessage(label, build)
    );
}

/** Whether an update still sets anything (after paid fields are dropped). */
export function hasUpdates(body: Record<string, unknown>): boolean {
    return Object.values(body).some((v) => v !== undefined);
}

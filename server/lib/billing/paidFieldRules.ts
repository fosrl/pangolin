import type { TierFeature } from "@server/lib/billing/tierMatrix";

/**
 * How create/update routes treat body fields that belong to a paid feature
 * when the org isn't licensed for it. Fields are marked paid where the route
 * defines them (paidField() in paidFields.ts); these are the pure decisions,
 * with no DB or licence lookup, so they can be tested directly.
 *
 * - A paid field sent with the value it already has (dashboard forms send
 *   every field) is dropped silently.
 * - A paid field set to one of its `off` values (the feature not in use) is
 *   kept: turning a paid feature off is always allowed.
 * - Any other value would turn on or change the feature, so the whole
 *   request is **refused** with a message naming the feature, and nothing is
 *   changed.
 * - `whenUnlicensed` is written anyway, to keep a feature off after a
 *   downgrade.
 */
export type PaidFieldMarker = {
    feature: TierFeature;
    /** shown to the user, e.g. "Device approvals" */
    label: string;
    /** the values that mean the feature isn't in use */
    off: readonly unknown[];
    /** written when the org isn't licensed and the request doesn't need the feature */
    whenUnlicensed?: unknown;
};

export type PaidFieldPlan = {
    /** fields that would turn on or change an unlicensed feature */
    blocked: { field: string; marker: PaidFieldMarker }[];
    /** unlicensed fields sent with their stored value: drop them */
    drop: string[];
    /** values to write for unlicensed features (whenUnlicensed) */
    force: Record<string, unknown>;
};

function normalize(value: unknown): unknown {
    if (value === undefined || value === null) return null;
    if (typeof value === "object") return JSON.stringify(value);
    return value;
}

/**
 * Whether sending `value` changes `current`. Arrays and objects are compared
 * as JSON, so `["a"]` matches a column storing `'["a"]'`.
 */
export function paidValueChanges(value: unknown, current: unknown): boolean {
    return normalize(value) !== normalize(current);
}

export function planPaidFields(options: {
    body: Record<string, unknown>;
    /** the body's paid fields, by name */
    fields: Record<string, PaidFieldMarker>;
    isLicensed: (feature: TierFeature) => boolean;
    /** the stored row on update; omit on create */
    current?: Record<string, unknown>;
}): PaidFieldPlan {
    const plan: PaidFieldPlan = { blocked: [], drop: [], force: {} };
    for (const [field, marker] of Object.entries(options.fields)) {
        if (options.isLicensed(marker.feature)) continue;
        if (marker.whenUnlicensed !== undefined) {
            plan.force[field] = marker.whenUnlicensed;
        }
        if (!Object.hasOwn(options.body, field)) continue;
        const value = options.body[field];
        if (value === undefined) continue;
        if (
            options.current &&
            !paidValueChanges(value, options.current[field])
        ) {
            if (!(field in plan.force)) plan.drop.push(field);
            continue;
        }
        if (marker.off.some((o) => !paidValueChanges(value, o))) continue;
        plan.blocked.push({ field, marker });
    }
    return plan;
}

export type Build = "oss" | "enterprise" | "saas";

/** Where a paid feature is available, for the build this server runs. */
export function paidFeatureAvailability(build: Build): string {
    switch (build) {
        case "oss":
            return "It's available in Pangolin Enterprise Edition and paid Pangolin Cloud plans, not in the Community Edition.";
        case "enterprise":
            return "It needs an active Enterprise Edition license.";
        case "saas":
            return "It isn't included in this organization's Pangolin Cloud plan; upgrade the plan to use it.";
    }
}

/** The 403 message for a request that asks for unlicensed features. */
export function paidFieldsMessage(
    blocked: PaidFieldPlan["blocked"],
    build: Build
): string {
    const byLabel = new Map<string, string[]>();
    for (const { field, marker } of blocked) {
        byLabel.set(marker.label, [
            ...(byLabel.get(marker.label) ?? []),
            field
        ]);
    }
    const parts = [...byLabel].map(
        ([label, fields]) => `${fields.join(", ")} (${label})`
    );
    return `This request uses a paid feature: ${parts.join("; ")}. ${paidFeatureAvailability(build)} Nothing was changed.`;
}

/** The 403 message for one paid feature, for routes that check it directly. */
export function paidFeatureMessage(label: string, build: Build): string {
    return `${label} is a paid feature. ${paidFeatureAvailability(build)}`;
}

/** The note added to a paid field's schema description (API docs, MCP tools). */
export function paidFieldNote(label: string): string {
    return `Paid feature (${label}): needs Pangolin Enterprise Edition or a paid Pangolin Cloud plan. Without it, any value other than the feature's off value is refused with 403.`;
}

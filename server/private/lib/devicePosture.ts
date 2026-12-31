/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import {
    clients,
    currentFingerprint,
    db,
    devicePostureProfiles,
    orgs
} from "@server/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import {
    evaluatePosture,
    failedChecks,
    postureErrorMessage
} from "#private/lib/devicePostureEvaluate";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    DevicePostureResult,
    StoredDevicePosture
} from "@server/lib/devicePosture";
import {
    POSTURE_KEYS,
    POSTURE_PLATFORMS,
    type DevicePosturePolicy,
    type DevicePostureProfile,
    type PostureKey
} from "@server/lib/devicePostureChecks";

export type {
    DevicePostureResult,
    StoredDevicePosture
} from "@server/lib/devicePosture";

function parseRequirements(json: string): PostureKey[] {
    const saved: unknown = JSON.parse(json);
    if (!Array.isArray(saved)) return [];
    return POSTURE_KEYS.filter((key) => saved.includes(key));
}

/** The org's saved policy, or null when the org doesn't exist. */
export async function getDevicePosturePolicy(
    orgId: string
): Promise<DevicePosturePolicy | null> {
    // one query: this runs on every device ping
    const rows = await db
        .select({
            enabled: orgs.requireDevicePosture,
            profile: devicePostureProfiles
        })
        .from(orgs)
        .leftJoin(
            devicePostureProfiles,
            eq(devicePostureProfiles.orgId, orgs.orgId)
        )
        .where(eq(orgs.orgId, orgId));
    if (rows.length === 0) return null;

    const profiles: DevicePostureProfile[] = [];
    for (const platform of POSTURE_PLATFORMS) {
        const row = rows.find((r) => r.profile?.platform === platform)?.profile;
        if (!row) continue;
        profiles.push({
            platform,
            minOsVersion: row.minOsVersion,
            requirements: parseRequirements(row.requirements)
        });
    }
    return { enabled: rows[0].enabled, profiles };
}

async function getEnforcedProfiles(
    orgId: string
): Promise<DevicePostureProfile[] | null> {
    const policy = await getDevicePosturePolicy(orgId);
    if (!policy?.enabled) return null;
    // like the other org policies, not enforced without a license or plan
    if (!(await isLicensedOrSubscribed(orgId, tierMatrix.devicePosture))) {
        return null;
    }
    return policy.profiles;
}

export async function checkDevicePosture(props: {
    orgId: string;
    fingerprint: unknown;
    postures: unknown;
}): Promise<DevicePostureResult> {
    const profiles = await getEnforcedProfiles(props.orgId);
    if (!profiles) return { allowed: true };

    const failed = failedChecks(
        evaluatePosture(profiles, props.fingerprint, props.postures)
    );
    if (failed.length === 0) return { allowed: true };

    return {
        allowed: false,
        error: {
            code: "ORG_ACCESS_POLICY_DEVICE_POSTURE",
            message: postureErrorMessage(failed),
            checks: failed
        }
    };
}

export async function getStoredDevicePostures(
    orgId: string,
    clientIds?: number[]
): Promise<Map<number, StoredDevicePosture> | null> {
    const profiles = await getEnforcedProfiles(orgId);
    if (!profiles) return null;

    const devices = await db
        .select({
            clientId: clients.clientId,
            fingerprint: currentFingerprint
        })
        .from(clients)
        // not olms.clientId, which is only the last org the device used
        .leftJoin(
            currentFingerprint,
            eq(currentFingerprint.olmId, clients.olmId)
        )
        .where(
            and(
                eq(clients.orgId, orgId),
                isNotNull(clients.userId),
                clientIds ? inArray(clients.clientId, clientIds) : undefined
            )
        );

    return new Map(
        devices.map(
            ({ clientId, fingerprint }): [number, StoredDevicePosture] => {
                if (!fingerprint)
                    return [clientId, { status: "unknown", checks: [] }];
                // the row holds both the fingerprint and the posture values
                const checks = evaluatePosture(
                    profiles,
                    fingerprint,
                    fingerprint
                );
                const status =
                    failedChecks(checks).length > 0 ? "failing" : "passing";
                return [clientId, { status, checks }];
            }
        )
    );
}

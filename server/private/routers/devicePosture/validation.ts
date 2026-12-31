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

import { z } from "zod";
import { paidField } from "@server/lib/billing/paidFields";
import { TierFeature } from "@server/lib/billing/tierMatrix";
import {
    isMinOsVersion,
    PLATFORM_POSTURE_KEYS,
    POSTURE_KEYS,
    POSTURE_PLATFORMS,
    supportsMinOsVersion
} from "@server/lib/devicePostureChecks";

export const orgParamsSchema = z.strictObject({ orgId: z.string() });

const profileSchema = z
    .strictObject({
        platform: z.enum(POSTURE_PLATFORMS),
        minOsVersion: z
            .string()
            .trim()
            .nullable()
            .default(null)
            .describe(
                "Oldest operating system version allowed, e.g. 15.1 on macOS or 10.0.22631 on Windows (always 10.0.<build>, without the update revision). Null allows any version. Not supported on linux."
            ),
        requirements: z
            .array(z.enum(POSTURE_KEYS))
            .default([])
            .describe(
                `Checks the device must pass. ${POSTURE_PLATFORMS.map(
                    (p) =>
                        `${p}: ${PLATFORM_POSTURE_KEYS[p].join(", ") || "none"}`
                ).join("; ")}.`
            )
    })
    .superRefine((profile, ctx) => {
        if (profile.minOsVersion && !supportsMinOsVersion(profile.platform)) {
            ctx.addIssue({
                code: "custom",
                path: ["minOsVersion"],
                message: `A minimum version can't be required on ${profile.platform}`
            });
        } else if (
            profile.minOsVersion !== null &&
            !isMinOsVersion(profile.platform, profile.minOsVersion)
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["minOsVersion"],
                message:
                    profile.platform === "windows"
                        ? "Use 10.0 and the build number, for example 10.0.22631"
                        : "Use numbers separated by dots, for example 15.1"
            });
        }
        for (const key of profile.requirements) {
            if (!PLATFORM_POSTURE_KEYS[profile.platform].includes(key)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["requirements"],
                    message: `${key} can't be required on ${profile.platform}`
                });
            }
        }
    });

export const profilesSchema = z
    .array(profileSchema)
    .refine(
        (profiles) =>
            new Set(profiles.map((p) => p.platform)).size === profiles.length,
        { message: "Each operating system can only have one profile" }
    )
    .describe(
        "Requirements per operating system. Replaces the saved list. While the policy is on, devices on an operating system that isn't listed can't connect."
    );

const marker = {
    feature: TierFeature.DevicePosture,
    label: "Device posture"
} as const;

export const updateBodySchema = z.strictObject({
    enabled: paidField(
        z
            .boolean()
            .optional()
            .describe(
                "Whether user devices must meet the profiles to connect. Connected devices that don't are disconnected."
            ),
        { ...marker, off: [false] }
    ),
    profiles: paidField(profilesSchema.optional(), { ...marker, off: [[]] })
});

export const policyResponseSchema = z.object({
    enabled: z.boolean().openapi({
        description:
            "Whether user devices must meet the profiles below to connect."
    }),
    profiles: z.array(
        z.object({
            platform: z.enum(POSTURE_PLATFORMS),
            minOsVersion: z.string().nullable(),
            requirements: z.array(z.enum(POSTURE_KEYS))
        })
    )
});

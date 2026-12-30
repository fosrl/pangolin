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
    PLATFORM_POSTURE_KEYS,
    POSTURE_PLATFORMS,
    type DevicePostureProfile,
    type PostureCheck,
    type PostureKey,
    type PosturePlatform
} from "@server/lib/devicePostureChecks";

/**
 * Compares what a device reports with its org's posture profiles. Pure, so it
 * can be tested without a database. The texts are English because they go to
 * the clients, like the other olm error messages.
 */

const PLATFORM_NAMES: Record<PosturePlatform, string> = {
    macos: "macOS",
    windows: "Windows",
    linux: "Linux",
    ios: "iOS",
    android: "Android"
};

type CheckText = { label: string; fix: string; problem?: string };

const NO_TPM: CheckText = {
    label: "TPM",
    problem: "No TPM was found.",
    fix: "Check that it is enabled in the device's firmware settings."
};

const CHECK_TEXTS: Record<
    PosturePlatform,
    Partial<Record<PostureKey, CheckText>>
> = {
    macos: {
        diskEncrypted: {
            label: "FileVault disk encryption",
            fix: "Turn on FileVault in System Settings > Privacy & Security."
        },
        firewallEnabled: {
            label: "Firewall",
            fix: "Turn it on in System Settings > Network > Firewall."
        },
        macosFirewallStealthMode: {
            label: "Firewall stealth mode",
            fix: "Turn it on in System Settings > Network > Firewall > Options."
        },
        macosSipEnabled: {
            label: "System Integrity Protection",
            fix: "Start up in macOS Recovery and run “csrutil enable” in Terminal."
        },
        macosGatekeeperEnabled: {
            label: "Gatekeeper",
            fix: "In System Settings > Privacy & Security, don't allow applications from anywhere."
        },
        autoUpdatesEnabled: {
            label: "Automatic updates",
            fix: "Turn on every automatic update option in System Settings > General > Software Update."
        },
        biometricsEnabled: {
            label: "Touch ID unlock",
            fix: "Set up Touch ID to unlock this Mac in System Settings > Touch ID & Password."
        }
    },
    windows: {
        diskEncrypted: {
            label: "Disk encryption",
            fix: "Turn on BitLocker or device encryption in Windows Settings."
        },
        firewallEnabled: {
            label: "Firewall",
            fix: "Turn it on for all network types in Windows Security > Firewall & network protection."
        },
        windowsAntivirusEnabled: {
            label: "Antivirus",
            fix: "Turn it on in Windows Security > Virus & threat protection."
        },
        tpmAvailable: NO_TPM
    },
    linux: {
        diskEncrypted: {
            label: "Disk encryption",
            fix: "The disk must be encrypted, for example with LUKS."
        },
        firewallEnabled: {
            label: "Firewall",
            fix: "Turn on the system firewall."
        },
        linuxAppArmorEnabled: { label: "AppArmor", fix: "Enable AppArmor." },
        linuxSELinuxEnabled: { label: "SELinux", fix: "Enable SELinux." },
        tpmAvailable: NO_TPM
    },
    ios: {},
    android: {
        diskEncrypted: {
            label: "Disk encryption",
            fix: "Turn on encryption in the device's security settings."
        }
    }
};

/**
 * The numeric version in what a client reports: "15.1.0" on Apple and Android
 * devices, "Windows 11 (10.0.22631)" on Windows. Null when there is none.
 */
export function parseOsVersion(
    platform: PosturePlatform,
    reported: unknown
): number[] | null {
    if (typeof reported !== "string") return null;
    const match =
        platform === "windows"
            ? reported.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/)
            : reported.trim().match(/^(\d+(?:\.\d+)*)/);
    return match ? match[1].split(".").map(Number) : null;
}

export function compareVersions(a: number[], b: number[]): number {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : {};
}

function checkOsVersion(
    platform: PosturePlatform,
    required: string,
    reported: unknown
): PostureCheck {
    const name = PLATFORM_NAMES[platform];
    const base = {
        id: "osVersion" as const,
        label: `${name} version`,
        required
    };
    const version = parseOsVersion(platform, reported);
    if (!version) {
        return {
            ...base,
            status: "unknown",
            message: `Your ${name} version couldn't be checked. Version ${required} or later is required.`
        };
    }
    const current = String(reported);
    if (compareVersions(version, required.split(".").map(Number)) >= 0) {
        return { ...base, current, status: "pass", message: "" };
    }
    return {
        ...base,
        current,
        status: "fail",
        message: `${name} ${required} or later is required. This device has ${current}. Update your operating system.`
    };
}

/** Every requirement for the device's operating system, met or not. */
export function evaluatePosture(
    profiles: DevicePostureProfile[],
    fingerprint: unknown,
    postures: unknown
): PostureCheck[] {
    const reportedPlatform = asRecord(fingerprint).platform;
    const platform = POSTURE_PLATFORMS.find(
        (p) =>
            typeof reportedPlatform === "string" &&
            p === reportedPlatform.toLowerCase()
    );
    if (!platform) {
        return [
            {
                id: "platform",
                label: "Operating system",
                status: "unknown",
                message:
                    "This device didn't report its operating system. Update Pangolin and try again."
            }
        ];
    }

    const profile = profiles.find((p) => p.platform === platform);
    if (!profile) {
        return [
            {
                id: "platform",
                label: "Operating system",
                status: "fail",
                message: `Your organization doesn't allow ${PLATFORM_NAMES[platform]} devices to connect.`
            }
        ];
    }

    const checks: PostureCheck[] = [
        {
            id: "platform",
            label: "Operating system",
            status: "pass",
            message: ""
        }
    ];
    if (profile.minOsVersion) {
        checks.push(
            checkOsVersion(
                platform,
                profile.minOsVersion,
                asRecord(fingerprint).osVersion
            )
        );
    }

    const reported = asRecord(postures);
    for (const key of PLATFORM_POSTURE_KEYS[platform]) {
        if (!profile.requirements.includes(key)) continue;
        const text = CHECK_TEXTS[platform][key] ?? { label: key, fix: "" };
        const value = reported[key];
        if (value === true) {
            checks.push({
                id: key,
                label: text.label,
                status: "pass",
                message: ""
            });
        } else if (value === false) {
            checks.push({
                id: key,
                label: text.label,
                status: "fail",
                message: `${text.problem ?? `${text.label} is off.`} ${text.fix}`
            });
        } else {
            checks.push({
                id: key,
                label: text.label,
                status: "unknown",
                message: `${text.label} couldn't be checked. ${text.fix}`
            });
        }
    }
    return checks;
}

export function failedChecks(checks: PostureCheck[]): PostureCheck[] {
    return checks.filter((c) => c.status !== "pass");
}

/** The text shown by clients that don't render the list of checks. */
export function postureErrorMessage(failed: PostureCheck[]): string {
    return [
        "This device doesn't meet your organization's security requirements:",
        ...failed.map((c) => `• ${c.message}`)
    ].join("\n");
}

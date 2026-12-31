/**
 * The device posture checks an org can require, by operating system. Shared
 * by the API (validation), the enforcement code and the dashboard, so it has
 * no imports.
 */
export const POSTURE_PLATFORMS = [
    "macos",
    "windows",
    "linux",
    "ios",
    "android"
] as const;
export type PosturePlatform = (typeof POSTURE_PLATFORMS)[number];

/** The posture values clients report (columns of currentFingerprint). */
export const POSTURE_KEYS = [
    "diskEncrypted",
    "firewallEnabled",
    "macosFirewallStealthMode",
    "macosSipEnabled",
    "macosGatekeeperEnabled",
    "autoUpdatesEnabled",
    "biometricsEnabled",
    "windowsAntivirusEnabled",
    "tpmAvailable",
    "linuxAppArmorEnabled",
    "linuxSELinuxEnabled"
] as const;
export type PostureKey = (typeof POSTURE_KEYS)[number];

/** What each operating system's client can report, so what can be required. */
export const PLATFORM_POSTURE_KEYS: Record<
    PosturePlatform,
    readonly PostureKey[]
> = {
    macos: [
        "diskEncrypted",
        "firewallEnabled",
        "macosFirewallStealthMode",
        "macosSipEnabled",
        "macosGatekeeperEnabled",
        "autoUpdatesEnabled",
        "biometricsEnabled"
    ],
    windows: [
        "diskEncrypted",
        "firewallEnabled",
        "windowsAntivirusEnabled",
        "tpmAvailable"
    ],
    linux: [
        "diskEncrypted",
        "firewallEnabled",
        "linuxAppArmorEnabled",
        "linuxSELinuxEnabled",
        "tpmAvailable"
    ],
    ios: [],
    android: ["diskEncrypted"]
};

/** Linux clients report a distribution name, which can't be compared. */
export function supportsMinOsVersion(platform: PosturePlatform): boolean {
    return platform !== "linux";
}

/**
 * Whether a minimum version can be compared with what the operating system's
 * client reports: 15 or 15.1 in general, always 10.0.<build> on Windows. A bare
 * build or an update revision there would block every device.
 */
export function isMinOsVersion(
    platform: PosturePlatform,
    version: string
): boolean {
    if (!supportsMinOsVersion(platform)) return false;
    return platform === "windows"
        ? /^10\.0\.\d{5}$/.test(version)
        : /^\d{1,3}(\.\d{1,3}){0,2}$/.test(version);
}

export type DevicePostureProfile = {
    platform: PosturePlatform;
    /** null means any version */
    minOsVersion: string | null;
    requirements: PostureKey[];
};

export type DevicePosturePolicy = {
    enabled: boolean;
    profiles: DevicePostureProfile[];
};

/**
 * How a user device compares to its org's requirements, from its last report.
 * none: the org has no enforced policy. unknown: the device never reported.
 */
export const POSTURE_STATUSES = [
    "passing",
    "failing",
    "unknown",
    "none"
] as const;
export type PostureStatus = (typeof POSTURE_STATUSES)[number];

/**
 * One requirement checked against a device. Sent to the client when it is
 * refused, so it can show what to fix.
 */
export type PostureCheck = {
    id: "platform" | "osVersion" | PostureKey;
    label: string;
    /** unknown: the device didn't report it. It counts as not met. */
    status: "pass" | "fail" | "unknown";
    /** what is wrong and how to fix it; empty when met */
    message: string;
    /** set for osVersion */
    current?: string;
    required?: string;
};

/** Response of POST /org/{orgId}/device-posture/test. */
export type TestDevicePostureResponse = {
    totalDevices: number;
    blockedDevices: number;
    /** the blocked ones the caller can see, up to the requested limit */
    devices: {
        clientId: number;
        niceId: string;
        name: string;
        userId: string | null;
        username: string | null;
        userEmail: string | null;
        online: boolean;
        agent: string | null;
        agentVersion: string | null;
        olmVersion: string | null;
        lastSeen: number;
        fingerprint: {
            platform: string | null;
            osVersion: string | null;
            kernelVersion: string | null;
            arch: string | null;
            deviceModel: string | null;
            serialNumber: string | null;
            username: string | null;
            hostname: string | null;
        };
        failedChecks: PostureCheck["id"][];
    }[];
};

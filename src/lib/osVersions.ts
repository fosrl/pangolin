import {
    isMinOsVersion,
    type PosturePlatform
} from "@server/lib/devicePostureChecks";

export type KnownOsVersion = {
    /** the minimum version to save */
    version: string;
    /** product name, not translated */
    title: string;
};

/**
 * Releases offered in the minimum version picker, newest first. Any other
 * version can be typed, so a missing release is an inconvenience, not a limit.
 * Add new ones here when they come out.
 *
 * Windows 11 26H1 (build 28000) is left out on purpose: it only ships on some
 * new hardware and has a higher build than 26H2, so requiring it would block
 * up-to-date 26H2 devices.
 */
export const KNOWN_OS_VERSIONS: Record<
    PosturePlatform,
    readonly KnownOsVersion[]
> = {
    macos: [
        { version: "27", title: "macOS 27 Golden Gate" },
        { version: "26", title: "macOS 26 Tahoe" },
        { version: "15", title: "macOS 15 Sequoia" },
        { version: "14", title: "macOS 14 Sonoma" }
    ],
    windows: [
        { version: "10.0.26300", title: "Windows 11 26H2" },
        { version: "10.0.26200", title: "Windows 11 25H2" },
        { version: "10.0.26100", title: "Windows 11 24H2" },
        { version: "10.0.22631", title: "Windows 11 23H2" },
        { version: "10.0.22621", title: "Windows 11 22H2" },
        { version: "10.0.22000", title: "Windows 11 21H2" },
        { version: "10.0.19045", title: "Windows 10 22H2" }
    ],
    linux: [],
    // Apple went from 18 to 26
    ios: ["27", "26", "18", "17"].map((version) => ({
        version,
        title: `iOS ${version}`
    })),
    android: ["17", "16", "15", "14", "13", "12", "11", "10"].map(
        (version) => ({ version, title: `Android ${version}` })
    )
};

/** 26.0 and 26 are the same requirement. */
function withoutTrailingZeros(version: string): string {
    return version.replace(/(\.0+)+$/, "");
}

export function findKnownOsVersion(
    platform: PosturePlatform,
    version: string
): KnownOsVersion | undefined {
    return KNOWN_OS_VERSIONS[platform].find(
        (known) =>
            withoutTrailingZeros(known.version) ===
            withoutTrailingZeros(version)
    );
}

/** e.g. "Windows 11 24H2 (10.0.26100)", "macOS 26 Tahoe", or "15.4". */
export function formatMinOsVersion(
    platform: PosturePlatform,
    version: string
): string {
    const known = findKnownOsVersion(platform, version);
    if (!known) return version;
    return platform === "windows"
        ? `${known.title} (${known.version})`
        : known.title;
}

/**
 * The version an admin typed, as it should be saved, or null when it isn't
 * one. On Windows a build number is enough, and an update revision is dropped
 * because devices don't report it.
 */
export function parseTypedOsVersion(
    platform: PosturePlatform,
    text: string
): string | null {
    let version = text.trim();
    if (platform === "windows") {
        const build = version.match(/^(?:10\.0\.)?(\d{5})(?:\.\d+)?$/);
        if (!build) return null;
        version = `10.0.${build[1]}`;
    }
    return isMinOsVersion(platform, version) ? version : null;
}

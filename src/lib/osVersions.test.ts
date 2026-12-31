import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isMinOsVersion,
    POSTURE_PLATFORMS
} from "@server/lib/devicePostureChecks";
import {
    findKnownOsVersion,
    formatMinOsVersion,
    KNOWN_OS_VERSIONS,
    parseTypedOsVersion
} from "./osVersions";

test("every offered version is one the API accepts", () => {
    for (const platform of POSTURE_PLATFORMS) {
        for (const { version } of KNOWN_OS_VERSIONS[platform]) {
            assert.ok(isMinOsVersion(platform, version), version);
        }
    }
});

test("a trailing .0 is the same release", () => {
    assert.equal(findKnownOsVersion("macos", "26.0")?.version, "26");
    assert.equal(findKnownOsVersion("macos", "26.1"), undefined);
    assert.equal(findKnownOsVersion("android", "10")?.version, "10");
});

test("versions are shown by name when known", () => {
    assert.equal(
        formatMinOsVersion("windows", "10.0.26100"),
        "Windows 11 24H2 (10.0.26100)"
    );
    assert.equal(formatMinOsVersion("macos", "26.0"), "macOS 26 Tahoe");
    assert.equal(formatMinOsVersion("macos", "15.4"), "15.4");
});

test("a typed Windows build becomes the version devices report", () => {
    for (const text of ["22631", "10.0.22631", " 10.0.22631.4000 "]) {
        assert.equal(parseTypedOsVersion("windows", text), "10.0.22631", text);
    }
    assert.equal(parseTypedOsVersion("windows", "11"), null);
});

test("other text isn't a version", () => {
    assert.equal(parseTypedOsVersion("macos", "15.4"), "15.4");
    assert.equal(parseTypedOsVersion("macos", "tahoe"), null);
    assert.equal(parseTypedOsVersion("macos", ""), null);
});

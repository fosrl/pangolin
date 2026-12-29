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

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    evaluatePosture,
    failedChecks,
    parseOsVersion,
    postureErrorMessage
} from "./devicePostureEvaluate";
import type { DevicePostureProfile } from "@server/lib/devicePostureChecks";

const mac: DevicePostureProfile = {
    platform: "macos",
    minOsVersion: "15.1",
    requirements: ["diskEncrypted", "firewallEnabled"]
};
const failedIds = (
    profiles: DevicePostureProfile[],
    fingerprint: unknown,
    postures: unknown
) =>
    failedChecks(evaluatePosture(profiles, fingerprint, postures)).map(
        (c) => `${c.id}:${c.status}`
    );
const good = { diskEncrypted: true, firewallEnabled: true };

test("a device that meets every requirement passes", () => {
    assert.deepEqual(
        failedIds([mac], { platform: "macos", osVersion: "15.1.0" }, good),
        []
    );
});

test("only required checks count", () => {
    assert.deepEqual(
        failedIds(
            [mac],
            { platform: "macos", osVersion: "26.0" },
            { ...good, macosSipEnabled: false }
        ),
        []
    );
});

test("a check that is off fails, one that wasn't reported is unknown", () => {
    assert.deepEqual(
        failedIds(
            [mac],
            { platform: "macos", osVersion: "15.1" },
            { firewallEnabled: false }
        ),
        ["diskEncrypted:unknown", "firewallEnabled:fail"]
    );
});

test("versions compare by number, not as text", () => {
    const profile = { ...mac, minOsVersion: "15.10", requirements: [] };
    assert.deepEqual(
        failedIds([profile], { platform: "macos", osVersion: "15.9.1" }, {}),
        ["osVersion:fail"]
    );
    assert.deepEqual(
        failedIds([profile], { platform: "macos", osVersion: "15.10.0" }, {}),
        []
    );
});

test("the Windows build is read from the name clients report", () => {
    assert.deepEqual(
        parseOsVersion("windows", "Windows 11 (10.0.22631)"),
        [10, 0, 22631]
    );
    assert.equal(parseOsVersion("windows", "Windows 11"), null);
});

test("a missing version is unknown when one is required", () => {
    assert.deepEqual(failedIds([mac], { platform: "macos" }, good), [
        "osVersion:unknown"
    ]);
});

test("an operating system without a profile is refused", () => {
    assert.deepEqual(failedIds([mac], { platform: "linux" }, good), [
        "platform:fail"
    ]);
});

test("a device that reports nothing is refused", () => {
    assert.deepEqual(failedIds([mac], undefined, undefined), [
        "platform:unknown"
    ]);
});

test("the message lists each failed check", () => {
    const message = postureErrorMessage(
        failedChecks(
            evaluatePosture(
                [mac],
                { platform: "macos", osVersion: "14.6.0" },
                { diskEncrypted: true, firewallEnabled: false }
            )
        )
    );
    assert.match(message, /macOS 15\.1 or later is required.*14\.6\.0/);
    assert.match(message, /Firewall is off/);
    assert.doesNotMatch(message, /FileVault/);
});

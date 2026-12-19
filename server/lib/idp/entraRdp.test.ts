import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidEntraDeviceName, rdpEntraScope } from "./entraRdp";

const AUDIENCE = "ms-device-service://termsrv.wvd.microsoft.com";

test("a device ID gives the id form of the RDP scope", () => {
    const deviceId = "2277beb9-c747-433e-a5a6-4044077df34a";
    assert.equal(
        rdpEntraScope(deviceId),
        `${AUDIENCE}/id/${deviceId}/user_impersonation`
    );
});

test("a hostname gives the name form of the RDP scope", () => {
    assert.equal(
        rdpEntraScope("DESKTOP-01"),
        `${AUDIENCE}/name/DESKTOP-01/user_impersonation`
    );
});

test("computer names up to 63 characters are valid device names", () => {
    assert.equal(isValidEntraDeviceName("DESKTOP-01"), true);
    assert.equal(isValidEntraDeviceName("a".repeat(63)), true);
});

test("anything that is not a computer name is rejected", () => {
    for (const name of [
        "",
        "a".repeat(64),
        ".desktop",
        "-desktop",
        "desk/top",
        "desk top",
        "desk:top"
    ]) {
        assert.equal(isValidEntraDeviceName(name), false, name);
    }
});

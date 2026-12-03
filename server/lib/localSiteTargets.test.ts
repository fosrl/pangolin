import { test } from "node:test";
import assert from "node:assert/strict";
import { localSiteTargetError } from "./localSiteTargets";

test("localSiteTargetError", () => {
    const blocked = [
        "127.0.0.1",
        "127.1.2.3",
        "localhost",
        "LOCALHOST",
        "foo.localhost",
        "pangolin",
        "pangolin.",
        "gerbil",
        "traefik",
        "0.0.0.0",
        "::1",
        "[::1]",
        "::",
        "::ffff:127.0.0.1",
        "169.254.169.254",
        "fe80::1",
        "2130706433",
        "0x7f000001"
    ];
    for (const t of blocked) {
        assert.equal(localSiteTargetError(t) !== null, true, `${t} is blocked`);
    }
    const allowed = [
        "10.0.0.5",
        "192.168.1.20",
        "172.18.0.4",
        "myapp",
        "grafana.internal",
        "example.com",
        "8.8.8.8",
        "pangolin-docs",
        "fd00::5"
    ];
    for (const t of allowed) {
        assert.equal(localSiteTargetError(t), null, `${t} is allowed`);
    }
});

test("localSiteTargetError allows every target with allowInternalTargets", () => {
    for (const t of ["127.0.0.1", "localhost", "pangolin", "169.254.1.1"]) {
        assert.equal(
            localSiteTargetError(t, undefined, true),
            null,
            `${t} is allowed`
        );
    }
});

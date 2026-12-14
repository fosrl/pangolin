import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CERT_CLEANUP_GRACE_CYCLES,
    CERT_CLEANUP_GRACE_MS,
    certificateDirForDomain,
    certificateDirsInUse,
    isCleanupGraceOver,
    isLocalCertificateExpired
} from "./certCleanup";

test("the grace period needs both enough cycles and enough time", () => {
    const since = 1_000_000;
    const later = since + CERT_CLEANUP_GRACE_MS;

    // signal-driven cycles seconds apart don't end it early
    assert.equal(
        isCleanupGraceOver(
            { since, cycles: CERT_CLEANUP_GRACE_CYCLES + 5 },
            since + 3_000
        ),
        false
    );
    // a long gap after a single cycle doesn't either
    assert.equal(isCleanupGraceOver({ since, cycles: 1 }, later * 2), false);
    assert.equal(
        isCleanupGraceOver({ since, cycles: CERT_CLEANUP_GRACE_CYCLES }, later),
        true
    );
});

test("a local certificate past its expiry counts as expired", () => {
    assert.equal(isLocalCertificateExpired(100, 99), false);
    assert.equal(isLocalCertificateExpired(100, 100), true);
    assert.equal(isLocalCertificateExpired(null, 100), false);
});

test("a domain is served from its own certificate before a wildcard", () => {
    const state = new Map([
        ["app.example.com", { exists: true, wildcard: false }],
        ["example.com", { exists: true, wildcard: true }],
        ["missing.example.com", { exists: false, wildcard: false }]
    ]);
    assert.equal(
        certificateDirForDomain("app.example.com", state),
        "app.example.com"
    );
    assert.equal(
        certificateDirForDomain("other.example.com", state),
        "example.com"
    );
    // an expired or half-written certificate falls back to the wildcard
    assert.equal(
        certificateDirForDomain("missing.example.com", state),
        "example.com"
    );
    assert.equal(certificateDirForDomain("example.org", state), null);
});

test("only certificates Traefik loads for an active domain are in use", () => {
    const state = new Map([
        ["app.example.com", { exists: true, wildcard: false }],
        // a wildcard none of the active domains need
        ["example.com", { exists: true, wildcard: true }],
        // a parent domain's own certificate nobody routes
        ["example.net", { exists: true, wildcard: false }],
        ["shop.example.net", { exists: true, wildcard: false }],
        // a wildcard that serves a subdomain
        ["example.org", { exists: true, wildcard: true }],
        // expired: counts as missing
        ["old.example.io", { exists: false, wildcard: false }]
    ]);
    const inUse = certificateDirsInUse(
        [
            "app.example.com",
            "shop.example.net",
            "blog.example.org",
            "old.example.io"
        ],
        state
    );
    assert.deepEqual(
        inUse,
        new Set(["app.example.com", "shop.example.net", "example.org"])
    );
});

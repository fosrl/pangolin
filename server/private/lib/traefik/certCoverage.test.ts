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
import { certificateCandidates, hasCertificateFor } from "./certCoverage";

const none = new Set<string>();

test("an exact certificate covers its own name", () => {
    const exact = new Set(["app.example.com"]);
    assert.equal(hasCertificateFor("app.example.com", exact, none), true);
    assert.equal(hasCertificateFor("api.example.com", exact, none), false);
});

test("a wildcard certificate covers one level of subdomain and its base", () => {
    const wildcard = new Set(["example.com"]);
    assert.equal(hasCertificateFor("app.example.com", none, wildcard), true);
    assert.equal(hasCertificateFor("example.com", none, wildcard), true);
    assert.equal(hasCertificateFor("a.b.example.com", none, wildcard), false);
});

test("a wildcard host needs a wildcard certificate for its own parent", () => {
    assert.equal(
        hasCertificateFor("*.example.com", none, new Set(["example.com"])),
        true
    );
    // *.app.example.com is not covered by a certificate for *.example.com
    assert.equal(
        hasCertificateFor("*.app.example.com", none, new Set(["example.com"])),
        false
    );
});

test("candidates include both stored forms of a covering wildcard", () => {
    assert.deepEqual(certificateCandidates("app.example.com"), {
        exact: "app.example.com",
        wildcard: [
            "app.example.com",
            "*.app.example.com",
            "example.com",
            "*.example.com"
        ]
    });
    assert.deepEqual(certificateCandidates("*.example.com"), {
        exact: "*.example.com",
        wildcard: ["example.com", "*.example.com"]
    });
});

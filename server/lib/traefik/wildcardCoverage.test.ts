import { test } from "node:test";
import assert from "node:assert/strict";
import {
    findCoveringWildcard,
    isDomainCoveredByWildcard
} from "./wildcardCoverage";

test("wildcard domain coverage", () => {
    // Test case 1: Basic wildcard certificate at example.com
    const basicWildcardCerts = new Map([
        ["example.com", { exists: true, wildcard: true }]
    ]);

    // Should match first-level subdomains
    assert.equal(
        isDomainCoveredByWildcard("level1.example.com", basicWildcardCerts),
        true,
        "Wildcard cert at example.com should match level1.example.com"
    );

    assert.equal(
        isDomainCoveredByWildcard("api.example.com", basicWildcardCerts),
        true,
        "Wildcard cert at example.com should match api.example.com"
    );

    assert.equal(
        isDomainCoveredByWildcard("www.example.com", basicWildcardCerts),
        true,
        "Wildcard cert at example.com should match www.example.com"
    );

    // A *.example.com cert does not cover the apex. Callers look the apex up
    // in the certificate state directly.
    assert.equal(
        isDomainCoveredByWildcard("example.com", basicWildcardCerts),
        false,
        "Wildcard cert at example.com should NOT match example.com itself"
    );

    // Should NOT match second-level subdomains
    assert.equal(
        isDomainCoveredByWildcard(
            "level2.level1.example.com",
            basicWildcardCerts
        ),
        false,
        "Wildcard cert at example.com should NOT match level2.level1.example.com"
    );

    assert.equal(
        isDomainCoveredByWildcard(
            "deep.nested.subdomain.example.com",
            basicWildcardCerts
        ),
        false,
        "Wildcard cert at example.com should NOT match deep.nested.subdomain.example.com"
    );

    // Should NOT match different domains
    assert.equal(
        isDomainCoveredByWildcard("test.otherdomain.com", basicWildcardCerts),
        false,
        "Wildcard cert at example.com should NOT match test.otherdomain.com"
    );

    assert.equal(
        isDomainCoveredByWildcard("notexample.com", basicWildcardCerts),
        false,
        "Wildcard cert at example.com should NOT match notexample.com"
    );

    // Test case 2: Multiple wildcard certificates
    const multipleWildcardCerts = new Map([
        ["example.com", { exists: true, wildcard: true }],
        ["test.org", { exists: true, wildcard: true }],
        ["api.service.net", { exists: true, wildcard: true }]
    ]);

    assert.equal(
        isDomainCoveredByWildcard("app.example.com", multipleWildcardCerts),
        true,
        "Should match subdomain of first wildcard cert"
    );

    assert.equal(
        isDomainCoveredByWildcard("staging.test.org", multipleWildcardCerts),
        true,
        "Should match subdomain of second wildcard cert"
    );

    assert.equal(
        isDomainCoveredByWildcard("v1.api.service.net", multipleWildcardCerts),
        true,
        "Should match subdomain of third wildcard cert"
    );

    assert.equal(
        isDomainCoveredByWildcard(
            "deep.nested.api.service.net",
            multipleWildcardCerts
        ),
        false,
        "Should NOT match multi-level subdomain of third wildcard cert"
    );

    // None of them cover their own apex
    for (const apex of ["example.com", "test.org", "api.service.net"]) {
        assert.equal(
            isDomainCoveredByWildcard(apex, multipleWildcardCerts),
            false,
            `Should NOT match the apex ${apex}`
        );
    }

    // Test case 3: Non-wildcard certificates (should not match anything)
    const nonWildcardCerts = new Map([
        ["example.com", { exists: true, wildcard: false }],
        ["specific.domain.com", { exists: true, wildcard: false }]
    ]);

    assert.equal(
        isDomainCoveredByWildcard("sub.example.com", nonWildcardCerts),
        false,
        "Non-wildcard cert should not match subdomains"
    );

    assert.equal(
        isDomainCoveredByWildcard("example.com", nonWildcardCerts),
        false,
        "Non-wildcard cert should not match even exact domain via this function"
    );

    // Test case 4: Non-existent certificates (should not match)
    const nonExistentCerts = new Map([
        ["example.com", { exists: false, wildcard: true }],
        ["missing.com", { exists: false, wildcard: true }]
    ]);

    assert.equal(
        isDomainCoveredByWildcard("sub.example.com", nonExistentCerts),
        false,
        "Non-existent wildcard cert should not match"
    );

    // Test case 5: Edge cases with special domain names
    const specialDomainCerts = new Map([
        ["localhost", { exists: true, wildcard: true }],
        ["127-0-0-1.nip.io", { exists: true, wildcard: true }],
        ["xn--e1afmkfd.xn--p1ai", { exists: true, wildcard: true }] // IDN domain
    ]);

    assert.equal(
        isDomainCoveredByWildcard("app.localhost", specialDomainCerts),
        true,
        "Should match subdomain of localhost wildcard"
    );

    assert.equal(
        isDomainCoveredByWildcard("test.127-0-0-1.nip.io", specialDomainCerts),
        true,
        "Should match subdomain of nip.io wildcard"
    );

    assert.equal(
        isDomainCoveredByWildcard(
            "sub.xn--e1afmkfd.xn--p1ai",
            specialDomainCerts
        ),
        true,
        "Should match subdomain of IDN wildcard"
    );

    // Test case 6: Empty input and edge cases
    const emptyCerts = new Map();

    assert.equal(
        isDomainCoveredByWildcard("any.domain.com", emptyCerts),
        false,
        "Empty certificate map should not match any domain"
    );

    // Test case 7: Domains with single character components
    const singleCharCerts = new Map([
        ["a.com", { exists: true, wildcard: true }],
        ["x.y.z", { exists: true, wildcard: true }]
    ]);

    assert.equal(
        isDomainCoveredByWildcard("b.a.com", singleCharCerts),
        true,
        "Should match single character subdomain"
    );

    assert.equal(
        isDomainCoveredByWildcard("w.x.y.z", singleCharCerts),
        true,
        "Should match single character subdomain of multi-part domain"
    );

    assert.equal(
        isDomainCoveredByWildcard("v.w.x.y.z", singleCharCerts),
        false,
        "Should NOT match multi-level subdomain of single char domain"
    );

    // Test case 8: Domains with numbers and hyphens
    const numericCerts = new Map([
        ["api-v2.service-1.com", { exists: true, wildcard: true }],
        ["123.456.net", { exists: true, wildcard: true }]
    ]);

    assert.equal(
        isDomainCoveredByWildcard("staging.api-v2.service-1.com", numericCerts),
        true,
        "Should match subdomain with hyphens and numbers"
    );

    assert.equal(
        isDomainCoveredByWildcard("test.123.456.net", numericCerts),
        true,
        "Should match subdomain with numeric components"
    );

    assert.equal(
        isDomainCoveredByWildcard(
            "deep.staging.api-v2.service-1.com",
            numericCerts
        ),
        false,
        "Should NOT match multi-level subdomain with hyphens and numbers"
    );
});

test("findCoveringWildcard returns the certificate covering a domain", () => {
    const state = new Map([
        ["example.com", { exists: true, wildcard: true }],
        ["exact.example.org", { exists: true, wildcard: false }],
        ["missing.example.net", { exists: false, wildcard: true }]
    ]);

    assert.equal(findCoveringWildcard("app.example.com", state), "example.com");
    assert.equal(findCoveringWildcard("*.example.com", state), "example.com");
    assert.equal(findCoveringWildcard("a.app.example.com", state), null);
    // Not a wildcard certificate, or one that isn't on disk
    assert.equal(findCoveringWildcard("app.exact.example.org", state), null);
    assert.equal(findCoveringWildcard("app.missing.example.net", state), null);
    assert.equal(findCoveringWildcard("localhost", state), null);
});

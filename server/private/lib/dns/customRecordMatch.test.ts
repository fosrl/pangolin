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

import { matchCustomRecords } from "./customRecordMatch";
import { test } from "node:test";
import assert from "node:assert/strict";

const zone = "example.com";

function record(fullDomain: string, type = "A") {
    return {
        fullDomain,
        type,
        values: ["192.0.2.1"],
        ttl: 300,
        priority: null,
        weight: null,
        port: null
    };
}

const zoneRecords = [
    record("example.com"),
    record("example.com", "MX"),
    record("coder.example.com"),
    record("*.coder.example.com"),
    record("fleet.example.com", "NS"),
    record("_imaps._tcp.example.com", "SRV"),
    record("_submission._tcp.example.com", "SRV"),
    record("app.nested.coder.example.com"),
    record("*.svc.example.com"),
    record("*.x.svc.example.com", "TXT")
];

function names(name: string) {
    return matchCustomRecords(zoneRecords, name, zone)
        .records.map((r) => `${r.fullDomain}/${r.type}`)
        .sort()
        .join(",");
}

function exists(name: string) {
    return matchCustomRecords(zoneRecords, name, zone).nameExists;
}

test("exact match", () => {
    assert.equal(
        names("example.com"),
        "example.com/A,example.com/MX",
        "apex returns all its records"
    );
    assert.equal(
        names("coder.example.com"),
        "coder.example.com/A",
        "an exact name is never answered by its child wildcard"
    );
    assert.equal(
        names("Coder.Example.Com."),
        "coder.example.com/A",
        "names are matched case-insensitively and without a trailing dot"
    );
    assert.equal(
        names("*.coder.example.com"),
        "*.coder.example.com/A",
        "the wildcard owner name itself matches literally"
    );
});

test("wildcard", () => {
    assert.equal(
        names("foo.coder.example.com"),
        "*.coder.example.com/A",
        "single-label name below a wildcard"
    );
    assert.equal(
        names("bar.baz.coder.example.com"),
        "*.coder.example.com/A",
        "multi-label name below a wildcard (RFC 4592)"
    );
    assert.equal(
        names("a.b.c.coder.example.com"),
        "*.coder.example.com/A",
        "deeply nested name below a wildcard"
    );
    assert.equal(
        names("other.nested.coder.example.com"),
        "",
        "an existing intermediate name blocks the wildcard above it"
    );
    assert.equal(
        exists("other.nested.coder.example.com"),
        false,
        "a blocked name is NXDOMAIN"
    );
    assert.equal(
        names("a.b.x.svc.example.com"),
        "*.x.svc.example.com/TXT",
        "the closest wildcard wins over one further up"
    );
    assert.equal(
        names("q.svc.example.com"),
        "*.svc.example.com/A",
        "a sibling of a nested wildcard uses the outer one"
    );
    assert.equal(
        names("unknown.example.com"),
        "",
        "no wildcard at the apex means nothing matches"
    );
    assert.equal(
        exists("unknown.example.com"),
        false,
        "an unknown name is NXDOMAIN"
    );
});

test("empty non-terminal", () => {
    assert.equal(
        names("_tcp.example.com"),
        "",
        "an empty non-terminal has no records"
    );
    assert.equal(
        exists("_tcp.example.com"),
        true,
        "an empty non-terminal exists (NODATA, not NXDOMAIN)"
    );
    assert.equal(
        names("nested.coder.example.com"),
        "",
        "an empty non-terminal is not answered by the wildcard above it"
    );
    assert.equal(
        exists("nested.coder.example.com"),
        true,
        "an empty non-terminal under a wildcard still exists"
    );
    assert.equal(exists("svc.example.com"), true, "a wildcard's parent exists");
    assert.equal(
        exists("x.svc.example.com"),
        true,
        "a nested wildcard's parent exists"
    );
});

test("out-of-zone", () => {
    assert.equal(
        names("example.org"),
        "",
        "names outside the zone never match"
    );
    assert.equal(
        names("notexample.com"),
        "",
        "a name that merely ends with the zone string does not match"
    );
    assert.equal(exists("com"), false, "the zone's parent does not exist");
});

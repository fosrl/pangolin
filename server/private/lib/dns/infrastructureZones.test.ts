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

import { getInfrastructureZones } from "./infrastructureZones";
import { test } from "node:test";
import assert from "node:assert/strict";

test("includes the cname and site extensions without dns.zones", () => {
    assert.deepEqual(
        getInfrastructureZones({
            cname_extension: "cname.example.com",
            site_extension: "site.example.com",
            cname_alternate_extensions: ["cname.example.net"],
            zones: []
        }),
        new Set(["cname.example.com", "site.example.com", "cname.example.net"])
    );
});

test("skips a site extension that isn't configured", () => {
    assert.deepEqual(
        getInfrastructureZones({ cname_extension: "cname.example.com" }),
        new Set(["cname.example.com"])
    );
});

test("keeps dns.zones and drops duplicates of the extensions", () => {
    assert.deepEqual(
        getInfrastructureZones({
            cname_extension: "cname.example.com",
            zones: ["cname.example.com", "ns.example.com"]
        }),
        new Set(["cname.example.com", "ns.example.com"])
    );
});

test("normalizes case and the trailing dot", () => {
    assert.deepEqual(
        getInfrastructureZones({ cname_extension: "CNAME.Example.com." }),
        new Set(["cname.example.com"])
    );
});

test("returns no zones when dns isn't configured", () => {
    assert.deepEqual(getInfrastructureZones(undefined), new Set());
});

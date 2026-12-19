import { findNextAvailableCidr, isIpInCidr } from "./ip";
import { test } from "node:test";
import assert from "node:assert/strict";

test("findNextAvailableCidr", () => {
    // Test 0: Basic IPv4 allocation with a subnet in the wrong range
    {
        const existing = ["100.90.130.1/30", "100.90.128.4/30"];
        const result = findNextAvailableCidr(existing, 30, "100.90.130.1/24");
        assert.equal(result, "100.90.130.4/30", "Basic IPv4 allocation failed");
    }

    // Test 1: Basic IPv4 allocation
    {
        const existing = ["10.0.0.0/16", "10.1.0.0/16"];
        const result = findNextAvailableCidr(existing, 16, "10.0.0.0/8");
        assert.equal(result, "10.2.0.0/16", "Basic IPv4 allocation failed");
    }

    // Test 2: Finding gap between allocations
    {
        const existing = ["10.0.0.0/16", "10.2.0.0/16"];
        const result = findNextAvailableCidr(existing, 16, "10.0.0.0/8");
        assert.equal(
            result,
            "10.1.0.0/16",
            "Finding gap between allocations failed"
        );
    }

    // Test 3: No available space
    {
        const existing = ["10.0.0.0/8"];
        const result = findNextAvailableCidr(existing, 8, "10.0.0.0/8");
        assert.equal(result, null, "No available space test failed");
    }

    // Test 4: Empty existing
    {
        const existing: string[] = [];
        const result = findNextAvailableCidr(existing, 30, "10.0.0.0/8");
        assert.equal(result, "10.0.0.0/30", "Empty existing test failed");
    }

    // Test 6: Empty input
    {
        const existing: string[] = [];
        const result = findNextAvailableCidr(existing, 16);
        assert.equal(result, null, "Empty input test failed");
    }

    // Test 7: Block size alignment
    {
        const existing = ["10.0.0.0/24"];
        const result = findNextAvailableCidr(existing, 24, "10.0.0.0/16");
        assert.equal(result, "10.0.1.0/24", "Block size alignment test failed");
    }

    // Test 8: Block size alignment
    {
        const existing: string[] = [];
        const result = findNextAvailableCidr(existing, 24, "10.0.0.0/16");
        assert.equal(result, "10.0.0.0/24", "Block size alignment test failed");
    }

    // Test 9: Large block size request
    {
        const existing = ["10.0.0.0/24", "10.0.1.0/24"];
        const result = findNextAvailableCidr(existing, 16, "10.0.0.0/16");
        assert.equal(result, null, "Large block size request test failed");
    }
});

test("isIpInCidr matches IPv4-mapped IPv6 addresses against IPv4 ranges", () => {
    // dotted form, as a dual-stack socket reports an IPv4 peer
    assert.equal(isIpInCidr("::ffff:192.168.1.10", "192.168.1.0/24"), true);
    assert.equal(isIpInCidr("::ffff:192.168.1.10", "192.168.2.0/24"), false);
    assert.equal(isIpInCidr("::ffff:10.0.0.5", "10.0.0.0/8"), true);

    // hexadecimal form of the same address
    assert.equal(isIpInCidr("::ffff:c0a8:10a", "192.168.1.0/24"), true);

    // plain addresses are unaffected
    assert.equal(isIpInCidr("192.168.1.10", "192.168.1.0/24"), true);
    assert.equal(isIpInCidr("2001:db8::1", "2001:db8::/32"), true);
    assert.equal(isIpInCidr("::1", "192.168.1.0/24"), false);
});

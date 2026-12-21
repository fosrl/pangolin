import {
    addressHost,
    findNextAvailableCidr,
    generateRemoteSubnets,
    generateSubnetProxyTargetV2,
    getClientPeerAllowedIps,
    getTunnelIpv6,
    overlapsTunnelIpv6Prefix,
    tunnelSourceAddrToIpv4
} from "./ip";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SiteResource } from "@server/db";
import config from "@server/lib/config";
import { ipv4ToOverlayIpv6 } from "./overlayIpv6";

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

// The tunnel IPv6 tests follow the configured orgs.ipv6_prefix, and are
// skipped when it is empty (IPv6 over the tunnel turned off).
const ipv6Prefix = config.getRawConfig().orgs.ipv6_prefix;
const ipv6Off = { skip: !ipv6Prefix };

function siteResource(overrides: Partial<SiteResource> = {}): SiteResource {
    return {
        siteResourceId: 1,
        orgId: "test-org",
        networkId: 1,
        defaultNetworkId: 1,
        requiresExitNodeConnection: false,
        niceId: "test-resource",
        name: "Test resource",
        ssl: false,
        mode: "host",
        scheme: null,
        proxyPort: null,
        destinationPort: null,
        destination: "2001:db8::10",
        enabled: true,
        alias: null,
        aliasAddress: null,
        cidrAlias: null,
        tcpPortRangeString: "*",
        udpPortRangeString: "*",
        disableIcmp: false,
        jit: false,
        allowAiTranslation: false,
        authDaemonPort: null,
        pamMode: null,
        authDaemonMode: null,
        domainId: null,
        subdomain: null,
        fullDomain: null,
        status: "approved",
        ...overrides
    };
}

const ipv6Client = { clientId: 7, pubKey: "key", subnet: "100.90.128.4/24" };

function clientIpv6HostPrefix(): string {
    return `${ipv4ToOverlayIpv6("100.90.128.4", ipv6Prefix)}/128`;
}

test("a client's tunnel IPv6 address keeps its subnet size", ipv6Off, () => {
    assert.equal(
        getTunnelIpv6("100.90.128.4/24"),
        `${ipv4ToOverlayIpv6("100.90.128.4", ipv6Prefix)}/120`
    );
    assert.equal(getTunnelIpv6(null), undefined);
});

test(
    "a client's site peer allows its IPv4 and IPv6 tunnel addresses",
    ipv6Off,
    () => {
        assert.deepEqual(getClientPeerAllowedIps("100.90.128.4/24"), [
            "100.90.128.4/32",
            clientIpv6HostPrefix()
        ]);
    }
);

test("an IPv6 host resource is a /128 remote subnet", () => {
    assert.deepEqual(generateRemoteSubnets([siteResource()]), [
        "2001:db8::10/128"
    ]);
    assert.deepEqual(
        generateRemoteSubnets([siteResource({ destination: "10.0.0.5" })]),
        ["10.0.0.5/32"]
    );
});

test(
    "an IPv6 host resource only matches the client's IPv6 address",
    ipv6Off,
    async () => {
        const targets = await generateSubnetProxyTargetV2(siteResource(), [
            ipv6Client
        ]);
        assert.deepEqual(targets, [
            {
                sourcePrefixes: [clientIpv6HostPrefix()],
                destPrefix: "2001:db8::10/128",
                portRange: [],
                disableIcmp: false,
                resourceId: 1
            }
        ]);
    }
);

test(
    "an IPv4 alias for an IPv6 host matches the client's IPv4 address",
    ipv6Off,
    async () => {
        const targets = await generateSubnetProxyTargetV2(
            siteResource({
                alias: "db.internal",
                aliasAddress: "100.96.128.9"
            }),
            [ipv6Client]
        );
        const aliasTarget = targets?.find((t) => t.rewriteTo);
        assert.deepEqual(aliasTarget?.sourcePrefixes, ["100.90.128.4/32"]);
        assert.equal(aliasTarget?.destPrefix, "100.96.128.9/32");
        assert.equal(aliasTarget?.rewriteTo, "2001:db8::10/128");
    }
);

test(
    "an IPv6 cidr resource matches the client's IPv6 address",
    ipv6Off,
    async () => {
        const targets = await generateSubnetProxyTargetV2(
            siteResource({ mode: "cidr", destination: "2001:db8:1::/64" }),
            [ipv6Client]
        );
        assert.deepEqual(
            targets?.map((t) => [t.destPrefix, t.sourcePrefixes]),
            [["2001:db8:1::/64", [clientIpv6HostPrefix()]]]
        );
    }
);

test("a gateway resource routes IPv6 as well as IPv4", ipv6Off, async () => {
    const targets = await generateSubnetProxyTargetV2(
        siteResource({ mode: "gateway", destination: "0.0.0.0/0" }),
        [ipv6Client]
    );
    assert.deepEqual(
        targets?.map((t) => [t.destPrefix, t.sourcePrefixes]),
        [
            ["0.0.0.0/0", ["100.90.128.4/32"]],
            ["::/0", [clientIpv6HostPrefix()]]
        ]
    );
});

test("a destination can't overlap the tunnel IPv6 prefix", ipv6Off, () => {
    const inside = ipv4ToOverlayIpv6("100.90.128.4", ipv6Prefix)!;
    assert.equal(overlapsTunnelIpv6Prefix(inside), true);
    assert.equal(overlapsTunnelIpv6Prefix("::/0"), true);
    assert.equal(overlapsTunnelIpv6Prefix("2001:db8::/64"), false);
    assert.equal(overlapsTunnelIpv6Prefix("10.0.0.0/8"), false);
});

test("the host part of a logged address is found for every form", () => {
    assert.equal(addressHost("100.90.128.4:38004"), "100.90.128.4");
    assert.equal(addressHost("100.90.128.4"), "100.90.128.4");
    assert.equal(addressHost("[2001:db8::1]:443"), "2001:db8::1");
    assert.equal(addressHost("2001:db8::1"), "2001:db8::1");
});

test(
    "a tunnel IPv6 source maps back to the client's IPv4 address",
    ipv6Off,
    () => {
        const v6 = ipv4ToOverlayIpv6("100.90.128.4", ipv6Prefix);
        assert.equal(tunnelSourceAddrToIpv4(`[${v6}]:38004`), "100.90.128.4");
        assert.equal(
            tunnelSourceAddrToIpv4("100.90.128.4:38004"),
            "100.90.128.4"
        );
        assert.equal(tunnelSourceAddrToIpv4("[2001:db8::1]:22"), "2001:db8::1");
    }
);

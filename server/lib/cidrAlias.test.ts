import { test } from "node:test";
import assert from "node:assert/strict";
import type { SiteResource } from "@server/db";
import { checkCidrAliasForDestination } from "./cidrAlias";
import {
    diffRemoteSubnetsForUpdate,
    generateRemoteSubnets,
    generateRemoteSubnetsToRemove,
    generateSubnetProxyTargetV2,
    isCidrAliasTarget,
    normalizeCidr,
    stripCidrAliasTargets
} from "./ip";

function cidrResource(overrides: Partial<SiteResource> = {}): SiteResource {
    return {
        siteResourceId: 1,
        orgId: "test-org",
        networkId: 1,
        defaultNetworkId: 1,
        requiresExitNodeConnection: false,
        niceId: "test-resource",
        name: "Test resource",
        ssl: false,
        mode: "cidr",
        scheme: null,
        proxyPort: null,
        destinationPort: null,
        destination: "192.168.1.0/24",
        enabled: true,
        alias: null,
        aliasAddress: null,
        cidrAlias: "192.168.100.0/24",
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

const client = { clientId: 7, pubKey: "key", subnet: "100.90.128.4/24" };

test("a cidr alias must be IPv4, the destination's size, and not overlap it", () => {
    assert.equal(
        checkCidrAliasForDestination("192.168.100.0/24", "192.168.1.0/24"),
        null
    );
    assert.match(
        checkCidrAliasForDestination("192.168.100.0/25", "192.168.1.0/24")!,
        /same size/
    );
    assert.match(
        checkCidrAliasForDestination("192.168.1.0/24", "192.168.1.0/24")!,
        /overlap/
    );
    assert.match(
        checkCidrAliasForDestination("not-a-cidr", "192.168.1.0/24")!,
        /valid IPv4/
    );
    assert.match(
        checkCidrAliasForDestination("192.168.100.0/24", "10.0.0.5")!,
        /destination/
    );
    assert.match(
        checkCidrAliasForDestination("fd00::/64", "fd01::/64")!,
        /valid IPv4/
    );
});

test("normalizeCidr drops host bits", () => {
    assert.equal(normalizeCidr("192.168.100.37/24"), "192.168.100.0/24");
    assert.equal(normalizeCidr("10.0.3.200/22"), "10.0.0.0/22");
    assert.equal(normalizeCidr("10.0.0.5/32"), "10.0.0.5/32");
});

test("clients route both the destination and the cidr alias to the site", () => {
    assert.deepEqual(generateRemoteSubnets([cidrResource()]), [
        "192.168.1.0/24",
        "192.168.100.0/24"
    ]);
    assert.deepEqual(
        generateRemoteSubnets([cidrResource({ cidrAlias: null })]),
        ["192.168.1.0/24"]
    );
    assert.deepEqual(
        generateRemoteSubnets([cidrResource({ enabled: false })]),
        []
    );
});

test("newt gets a target mapping the cidr alias onto the destination", async () => {
    const targets = await generateSubnetProxyTargetV2(cidrResource(), [client]);
    assert.deepEqual(
        targets?.map((t) => ({
            destPrefix: t.destPrefix,
            rewriteTo: t.rewriteTo,
            sourcePrefixes: t.sourcePrefixes
        })),
        [
            {
                destPrefix: "192.168.1.0/24",
                rewriteTo: undefined,
                sourcePrefixes: ["100.90.128.4/32"]
            },
            {
                destPrefix: "192.168.100.0/24",
                rewriteTo: "192.168.1.0/24",
                sourcePrefixes: ["100.90.128.4/32"]
            }
        ]
    );
});

test("only range-to-range targets are stripped for older newts", async () => {
    const cidrTargets = await generateSubnetProxyTargetV2(cidrResource(), [
        client
    ]);
    const hostTargets = await generateSubnetProxyTargetV2(
        cidrResource({
            mode: "host",
            destination: "10.0.0.5",
            alias: "app.internal",
            aliasAddress: "100.96.128.9",
            cidrAlias: null
        }),
        [client]
    );
    const all = [...cidrTargets!, ...hostTargets!];

    assert.deepEqual(
        all.map((t) => isCidrAliasTarget(t)),
        [false, true, false, false]
    );
    assert.deepEqual(
        stripCidrAliasTargets(all).map((t) => t.destPrefix),
        ["192.168.1.0/24", "10.0.0.5/32", "100.96.128.9/32"]
    );
});

test("losing a resource removes its cidr alias even when the destination is shared", () => {
    assert.deepEqual(generateRemoteSubnetsToRemove(cidrResource(), false), [
        "192.168.1.0/24",
        "192.168.100.0/24"
    ]);
    assert.deepEqual(generateRemoteSubnetsToRemove(cidrResource(), true), [
        "192.168.100.0/24"
    ]);
    assert.deepEqual(
        generateRemoteSubnetsToRemove(cidrResource({ cidrAlias: null }), true),
        []
    );
});

test("changing only the cidr alias never removes the destination from a client", () => {
    const diff = diffRemoteSubnetsForUpdate(
        cidrResource(),
        cidrResource({ cidrAlias: "192.168.200.0/24" }),
        false
    );
    assert.deepEqual(diff, {
        oldRemoteSubnets: ["192.168.100.0/24"],
        newRemoteSubnets: ["192.168.200.0/24"]
    });
});

test("changing the destination of a resource with a cidr alias keeps the alias", () => {
    const diff = diffRemoteSubnetsForUpdate(
        cidrResource(),
        cidrResource({ destination: "192.168.2.0/24" }),
        false
    );
    assert.deepEqual(diff, {
        oldRemoteSubnets: ["192.168.1.0/24"],
        newRemoteSubnets: ["192.168.2.0/24"]
    });
});

test("disabling a resource removes the destination and the cidr alias", () => {
    const diff = diffRemoteSubnetsForUpdate(
        cidrResource(),
        cidrResource({ enabled: false }),
        false
    );
    assert.deepEqual(diff, {
        oldRemoteSubnets: ["192.168.1.0/24", "192.168.100.0/24"],
        newRemoteSubnets: []
    });
});

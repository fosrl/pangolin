import { test } from "node:test";
import assert from "node:assert/strict";
import {
    buildHttpLoadBalancerServers,
    buildLoadBalancingStrategy,
    buildTcpUdpLoadBalancerServers
} from "./loadBalancer";
import type { TargetWithSite } from "./types";

function makeTarget(ip: string, siteType: string): TargetWithSite {
    return {
        targetId: 1,
        resourceId: 1,
        ip,
        port: 8080,
        internalPort: 9000,
        method: "http",
        enabled: true,
        health: "healthy",
        site: {
            siteId: 1,
            type: siteType,
            subnet: null,
            exitNodeId: null,
            online: true
        }
    };
}

test("builds load balancer servers and strategy", () => {
    const ipCases = [
        { ip: "2001:db8::1", host: "[2001:db8::1]" },
        { ip: "192.0.2.1", host: "192.0.2.1" }
    ];
    const cases = [
        ...ipCases,
        { ip: "backend.example.com", host: "backend.example.com" }
    ];

    for (const { ip, host } of cases) {
        const target = makeTarget(ip, "local");
        assert.deepEqual(
            buildHttpLoadBalancerServers([target]),
            [{ url: `http://${host}:8080` }],
            `Local HTTP target ${ip} should format its endpoint`
        );
        assert.deepEqual(
            buildTcpUdpLoadBalancerServers([target]),
            [{ address: `${host}:8080` }],
            `Local TCP/UDP target ${ip} should format its endpoint`
        );
    }

    for (const { ip, host } of ipCases) {
        const target = makeTarget("backend.example.com", "newt");
        target.site.subnet = `${ip}/${ip.includes(":") ? 128 : 32}`;

        assert.deepEqual(
            buildHttpLoadBalancerServers([target]),
            [{ url: `http://${host}:9000` }],
            "Newt HTTP target should use the subnet endpoint and internal port"
        );
        assert.deepEqual(
            buildTcpUdpLoadBalancerServers([target]),
            [{ address: `${host}:9000` }],
            "Newt TCP/UDP target should use the subnet endpoint and internal port"
        );
    }

    assert.deepEqual(
        buildLoadBalancingStrategy("wrr"),
        {},
        "Default wrr strategy should be omitted"
    );
    assert.deepEqual(
        buildLoadBalancingStrategy(null),
        {},
        "Missing strategy should be omitted"
    );
    for (const strategy of ["p2c", "hrw", "leasttime"]) {
        assert.deepEqual(
            buildLoadBalancingStrategy(strategy),
            { strategy },
            `${strategy} strategy should be emitted`
        );
    }
});

test("leaves out offline-site and unhealthy targets", () => {
    const online = makeTarget("192.0.2.1", "wireguard");
    const offline = makeTarget("192.0.2.2", "wireguard");
    offline.site.online = false;
    const unhealthy = makeTarget("192.0.2.3", "wireguard");
    unhealthy.health = "unhealthy";

    assert.deepEqual(
        buildHttpLoadBalancerServers([online, offline, unhealthy]),
        [{ url: "http://192.0.2.1:8080" }],
        "HTTP list should keep only the healthy target on an online site"
    );
    assert.deepEqual(
        buildTcpUdpLoadBalancerServers([online, offline, unhealthy]),
        [{ address: "192.0.2.1:8080" }],
        "TCP/UDP list should keep only the healthy target on an online site"
    );

    assert.deepEqual(
        buildHttpLoadBalancerServers([offline]),
        [],
        "HTTP list should be empty when every site is offline"
    );
    assert.deepEqual(
        buildTcpUdpLoadBalancerServers([offline]),
        [],
        "TCP/UDP list should be empty when every site is offline"
    );

    assert.deepEqual(
        buildHttpLoadBalancerServers([unhealthy, offline]),
        [],
        "An unhealthy target on an online site should not let offline targets back in"
    );
});

test("leaves out targets on an offline newt site", () => {
    const target = makeTarget("backend.example.com", "newt");
    target.site.subnet = "192.0.2.1/32";
    target.site.online = false;

    assert.deepEqual(buildHttpLoadBalancerServers([target]), []);
    assert.deepEqual(buildTcpUdpLoadBalancerServers([target]), []);
});

test("keeps local-site targets whatever the site's online flag says", () => {
    const target = makeTarget("192.0.2.1", "local");
    target.site.online = false;
    target.health = "unknown";

    assert.deepEqual(buildHttpLoadBalancerServers([target]), [
        { url: "http://192.0.2.1:8080" }
    ]);
    assert.deepEqual(buildTcpUdpLoadBalancerServers([target]), [
        { address: "192.0.2.1:8080" }
    ]);

    for (const excluded of [
        { ...target, enabled: false },
        { ...target, health: "unhealthy" }
    ]) {
        assert.deepEqual(buildHttpLoadBalancerServers([excluded]), []);
        assert.deepEqual(buildTcpUdpLoadBalancerServers([excluded]), []);
    }
});

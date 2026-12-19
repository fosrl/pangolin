import { test } from "node:test";
import assert from "node:assert/strict";
import type { SiteResource } from "@server/db";
import { generateSubnetProxyTargetV2 } from "@server/lib/ip";
import { resolvePrivateResourceScheme } from "./privateResourceScheme";

test("a private http resource always gets a scheme", () => {
    for (const unset of [undefined, null]) {
        assert.equal(
            resolvePrivateResourceScheme("http", unset, undefined),
            "http",
            "a new resource defaults to http"
        );
        assert.equal(
            resolvePrivateResourceScheme("http", unset, null),
            "http",
            "an existing resource stored without a scheme is repaired"
        );
        assert.equal(
            resolvePrivateResourceScheme("http", unset, "https"),
            "https",
            "a scheme set in the dashboard is kept"
        );
    }
});

test("the blueprint's scheme wins", () => {
    assert.equal(
        resolvePrivateResourceScheme("http", "https", undefined),
        "https"
    );
    assert.equal(resolvePrivateResourceScheme("http", "http", "https"), "http");
});

test("other modes get no default scheme", () => {
    assert.equal(
        resolvePrivateResourceScheme("host", undefined, undefined),
        undefined
    );
    assert.equal(resolvePrivateResourceScheme("inference", null, null), null);
});

test("newt gets a target for an http resource without a scheme in the blueprint", async () => {
    const resource = {
        siteResourceId: 1,
        mode: "http",
        enabled: true,
        ssl: false,
        destination: "127.0.0.1",
        destinationPort: 18789,
        fullDomain: "gateway.example.com",
        aliasAddress: "100.96.128.5",
        tcpPortRangeString: "443,80",
        udpPortRangeString: "",
        disableIcmp: true
    } as SiteResource;
    const client = { clientId: 7, pubKey: "key", subnet: "100.90.128.4/24" };

    assert.equal(
        await generateSubnetProxyTargetV2({ ...resource, scheme: null }, [
            client
        ]),
        undefined,
        "no scheme means no target"
    );

    const targets = await generateSubnetProxyTargetV2(
        {
            ...resource,
            scheme: resolvePrivateResourceScheme("http", undefined, null)!
        },
        [client]
    );
    assert.deepEqual(targets?.[0].httpTargets, [
        { destAddr: "127.0.0.1", destPort: 18789, scheme: "http" }
    ]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    localSiteTargetError,
    localSiteTargetErrors,
    type LocalSiteTargetOptions
} from "./localSiteTargets";

// Installer topology: Pangolin at 172.18.0.2, Gerbil (and Traefik in its
// namespace) at 172.18.0.3. Names resolve through this table only.
const DNS: Record<string, string[]> = {
    "10.0.0.5.nip.io": ["10.0.0.5"],
    "172.18.0.2.nip.io": ["172.18.0.2"],
    "localtest.me": ["127.0.0.1"],
    "host.docker.internal": ["172.17.0.1"],
    "127.1": ["127.0.0.1"],
    "metadata.example": ["169.254.169.254"],
    "dual.example": ["93.184.216.34", "::1"],
    myapp: ["172.18.0.9"],
    "example.com": ["93.184.216.34"]
};

const options: LocalSiteTargetOptions = {
    lookup: async (host) => DNS[host] ?? [],
    selfAddresses: ["172.18.0.2", "172.18.0.3", "127.0.0.1", "::1"]
};

async function assertBlocked(targets: string[], opts = options) {
    for (const t of targets) {
        assert.notEqual(
            await localSiteTargetError(t, opts),
            null,
            `${t} is blocked`
        );
    }
}

async function assertAllowed(targets: string[], opts = options) {
    for (const t of targets) {
        assert.equal(
            await localSiteTargetError(t, opts),
            null,
            `${t} is allowed`
        );
    }
}

test("localSiteTargetError blocks Pangolin's names, loopback and link-local", async () => {
    await assertBlocked([
        "127.0.0.1",
        "127.1.2.3",
        "localhost",
        "LOCALHOST",
        "foo.localhost",
        "pangolin",
        "pangolin.",
        "gerbil",
        "traefik",
        "badger",
        "0.0.0.0",
        "::1",
        "[::1]",
        "::",
        "::ffff:127.0.0.1",
        "169.254.169.254",
        "fe80::1",
        "2130706433",
        "0x7f000001"
    ]);
});

test("localSiteTargetError blocks Pangolin's own addresses and names that resolve to them", async () => {
    await assertBlocked([
        "172.18.0.2",
        "172.18.0.3",
        "::ffff:172.18.0.2",
        "172.18.0.2.nip.io",
        "127.0.0.1.",
        "127.1",
        "localtest.me",
        "metadata.example",
        "dual.example"
    ]);
});

test("localSiteTargetError blocks non-unicast and IPv4-wrapping IPv6 forms", async () => {
    await assertBlocked([
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
        "ff02::1",
        "64:ff9b::7f00:1",
        "64:ff9b:1::ac12:2",
        "::ffff:0:7f00:1",
        "2002:7f00:1::",
        "2001::1",
        "::7f00:1",
        "fec0::1",
        "100::1"
    ]);
});

test("localSiteTargetError refuses a name it could not resolve", async () => {
    const error = await localSiteTargetError("slow.example", {
        ...options,
        lookup: async () => {
            throw new Error("lookup timed out");
        }
    });
    assert.notEqual(error, null);
});

test("localSiteTargetError reserves pangolin and the internal hostname together", async () => {
    const opts = { ...options, internalHostname: "node-a" };
    await assertBlocked(["pangolin", "node-a", "x.node-a"], opts);
});

test("localSiteTargetError allows ordinary LAN and container targets", async () => {
    await assertAllowed([
        "10.0.0.5",
        "192.168.1.20",
        "172.18.0.4",
        "100.64.0.1",
        "fd00::5",
        "8.8.8.8",
        "2a00::1",
        "myapp",
        "10.0.0.5.nip.io",
        "host.docker.internal",
        "example.com",
        "pangolin-docs",
        "does-not-resolve.example"
    ]);
});

test("localSiteTargetError allows every target with allowInternalTargets", async () => {
    await assertAllowed(
        ["127.0.0.1", "localhost", "pangolin", "169.254.1.1", "172.18.0.2"],
        { ...options, allowInternalTargets: true }
    );
});

test("localSiteTargetErrors maps each target to its error", async () => {
    const errors = await localSiteTargetErrors(
        ["myapp", "172.18.0.2", "myapp"],
        options
    );
    assert.equal(errors.size, 2);
    assert.equal(errors.get("myapp"), null);
    assert.notEqual(errors.get("172.18.0.2"), null);
});

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    domainOrParentIn,
    listDomains,
    normalizeDomain,
    parseDomains,
    parseList
} from "./parse";

function sorted(set: Iterable<string>): string[] {
    return [...set].sort();
}

describe("parseDomains", () => {
    test("hosts format with comments and header entries", () => {
        const hosts = `
# Title: example hosts
127.0.0.1 localhost
127.0.0.1 localhost.localdomain
::1 localhost
255.255.255.255 broadcasthost
0.0.0.0 0.0.0.0

0.0.0.0 ads.example.com # trailing comment
0.0.0.0 Tracker.Example.NET
0.0.0.0 a.example.org b.example.org
  0.0.0.0   spaced.example.io
`;
        assert.deepEqual(sorted(parseDomains(hosts)), [
            "a.example.org",
            "ads.example.com",
            "b.example.org",
            "spaced.example.io",
            "tracker.example.net"
        ]);
    });

    test("plain domain list", () => {
        assert.deepEqual(
            sorted(
                parseDomains(
                    "one.example.com\r\ntwo.example.com.\n\nnot a domain!!\n"
                )
            ),
            ["one.example.com", "two.example.com"]
        );
    });

    test("duplicates collapse", () => {
        assert.equal(parseDomains("a.example.com\nA.EXAMPLE.COM\n").size, 1);
    });

    test("wildcard spellings", () => {
        assert.deepEqual(
            sorted(parseDomains("*.wild.example.com\n.dot.example.com\n")),
            ["dot.example.com", "wild.example.com"]
        );
    });
});

describe("parseList formats", () => {
    test("AdGuard and ABP rules", () => {
        const list = `
[Adblock Plus 2.0]
! Title: test
||ads.example.com^
||important.example.com^$important
||pipe.example.com^|
||*.star.example.com^
plain.example.com^
@@||ok.ads.example.com^
||script.example.com^$third-party
||client.example.com^$client=127.0.0.1
example.com##.banner
example.com#@#.banner
|https://url.example.com/path
/ads[0-9]+\\.example\\.com/
`;
        const parsed = parseList(list);
        assert.deepEqual(sorted(parsed.domains), [
            "ads.example.com",
            "important.example.com",
            "pipe.example.com",
            "plain.example.com",
            "star.example.com"
        ]);
        assert.deepEqual(sorted(parsed.exceptions), ["ok.ads.example.com"]);
        // two modifier rules, two cosmetic rules, one URL rule, one regex
        assert.equal(parsed.skipped, 6);
    });

    test("dnsmasq", () => {
        const parsed = parseList(
            [
                "address=/a.example.com/0.0.0.0",
                "address=/b.example.com/c.example.com/#",
                "address=/d.example.com/",
                "server=/e.example.com/",
                "local=/f.example.com/",
                "server=/fwd.example.com/1.1.1.1"
            ].join("\n")
        );
        assert.deepEqual(sorted(parsed.domains), [
            "a.example.com",
            "b.example.com",
            "c.example.com",
            "d.example.com",
            "e.example.com",
            "f.example.com"
        ]);
        assert.equal(parsed.skipped, 1);
    });

    test("unbound and BIND", () => {
        const parsed = parseList(
            [
                'local-zone: "a.example.com" always_nxdomain',
                'local-zone: "b.example.com" static',
                'local-data: "c.example.com A 0.0.0.0"',
                'local-zone: "open.example.com" transparent',
                'zone "d.example.com" { type master; file "null.zone.file"; };'
            ].join("\n")
        );
        assert.deepEqual(sorted(parsed.domains), [
            "a.example.com",
            "b.example.com",
            "c.example.com",
            "d.example.com"
        ]);
        assert.equal(parsed.skipped, 1);
    });

    test("RPZ", () => {
        const parsed = parseList(
            [
                "$TTL 2h",
                "@ IN SOA localhost. root.localhost. 1 6h 1h 1w 2h",
                "@ IN NS localhost.",
                "a.example.com CNAME .",
                "*.b.example.com CNAME .",
                "c.example.com 3600 IN CNAME .",
                "d.example.com CNAME rpz-passthru."
            ].join("\n")
        );
        assert.deepEqual(sorted(parsed.domains), [
            "a.example.com",
            "b.example.com",
            "c.example.com"
        ]);
        assert.equal(parsed.skipped, 1);
    });

    test("Pi-hole regex lines are skipped", () => {
        const parsed = parseList(
            "(\\.|^)example\\.com$\n^ad[0-9]*\\.example\\.net$\nok.example.org\n"
        );
        assert.deepEqual(sorted(parsed.domains), ["ok.example.org"]);
        assert.equal(parsed.skipped, 2);
    });
});

describe("listDomains", () => {
    const parsed = parseList(
        "||example.com^\n||sub.example.com^\n||deep.ok.example.com^\n||other.net^\n@@||ok.example.com^\n"
    );

    test("block lists drop what their own exceptions cover", () => {
        assert.deepEqual(sorted(listDomains(parsed, "block")), [
            "example.com",
            "other.net",
            "sub.example.com"
        ]);
    });

    test("allow lists take entries and exceptions alike", () => {
        assert.deepEqual(sorted(listDomains(parsed, "allow")), [
            "deep.ok.example.com",
            "example.com",
            "ok.example.com",
            "other.net",
            "sub.example.com"
        ]);
    });
});

describe("domainOrParentIn", () => {
    const set = new Set(["example.com", "com.au", "x.y.example.org"]);

    test("matches the name and its parents", () => {
        assert.equal(domainOrParentIn("example.com", set), true);
        assert.equal(domainOrParentIn("a.b.example.com", set), true);
        assert.equal(domainOrParentIn("w.x.y.example.org", set), true);
    });

    test("does not match siblings, partial labels or bare TLDs", () => {
        assert.equal(domainOrParentIn("notexample.com", set), false);
        assert.equal(domainOrParentIn("y.example.org", set), false);
        assert.equal(domainOrParentIn("com", new Set(["com"])), false);
        assert.equal(domainOrParentIn("a.com", new Set(["com"])), false);
    });
});

describe("normalizeDomain", () => {
    test("rejects things that are not domains", () => {
        for (const bad of [
            "",
            "localhost",
            "single",
            "1.2.3.44",
            "-bad.example.com",
            "exa mple.com",
            "http://example.com",
            "a".repeat(260) + ".com"
        ]) {
            assert.equal(normalizeDomain(bad), null, JSON.stringify(bad));
        }
    });

    test("normalizes case and trailing dots", () => {
        assert.equal(normalizeDomain(" Example.COM. "), "example.com");
        assert.equal(
            normalizeDomain("xn--80ak6aa92e.com"),
            "xn--80ak6aa92e.com"
        );
        assert.equal(
            normalizeDomain("_dmarc.example.com"),
            "_dmarc.example.com"
        );
    });
});

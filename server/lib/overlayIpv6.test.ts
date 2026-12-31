import { test } from "node:test";
import assert from "node:assert/strict";
import {
    bigIntToIpv6,
    DEFAULT_IPV6_OVERLAY_PREFIX,
    ipv4ToOverlayIpv6,
    ipv6ToBigInt,
    normalizeOverlayPrefix,
    overlayIpv6ToIpv4,
    parseOverlayPrefix
} from "./overlayIpv6";

const prefix = DEFAULT_IPV6_OVERLAY_PREFIX;

test("IPv6 parsing and formatting round-trip in compressed form", () => {
    for (const [input, canonical] of [
        ["::", "::"],
        ["::1", "::1"],
        ["2001:db8::1", "2001:db8::1"],
        ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
        ["fd50:616e:676f:0:0:0:645a:8005", "fd50:616e:676f::645a:8005"],
        ["1:0:0:2:0:0:0:3", "1:0:0:2::3"],
        ["1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8"],
        ["1:0:2:3:4:5:6:7", "1:0:2:3:4:5:6:7"],
        ["::ffff:192.0.2.1", "::ffff:c000:201"],
        ["[2001:db8::1]", "2001:db8::1"]
    ]) {
        const n = ipv6ToBigInt(input);
        assert.notEqual(n, null, input);
        assert.equal(bigIntToIpv6(n!), canonical, input);
    }
});

test("invalid IPv6 addresses are rejected", () => {
    for (const input of [
        "",
        "1::2::3",
        "1:2:3:4:5:6:7",
        "1:2:3:4:5:6:7:8:9",
        "12345::",
        "g::1",
        "192.0.2.1",
        "fe80::1%eth0",
        "::ffff:300.0.0.1"
    ]) {
        assert.equal(ipv6ToBigInt(input), null, input);
    }
});

test("only an IPv6 /96 is a valid overlay prefix", () => {
    assert.notEqual(parseOverlayPrefix(prefix), null);
    assert.equal(parseOverlayPrefix(""), null);
    assert.equal(parseOverlayPrefix("fd50:616e:676f::/64"), null);
    assert.equal(parseOverlayPrefix("100.90.128.0/20"), null);
    assert.equal(parseOverlayPrefix("fd50:616e:676f::"), null);
});

test("an IPv4 address maps into the low 32 bits of the prefix", () => {
    assert.equal(
        ipv4ToOverlayIpv6("100.90.128.5", prefix),
        "fd50:616e:676f::645a:8005"
    );
    assert.equal(ipv4ToOverlayIpv6("0.0.0.1", prefix), "fd50:616e:676f::1");
    assert.equal(
        ipv4ToOverlayIpv6("10.0.0.1", "fd00:1:2:3:4:5::/96"),
        "fd00:1:2:3:4:5:a00:1"
    );
});

test("a CIDR keeps its prefix length, shifted by 96", () => {
    assert.equal(
        ipv4ToOverlayIpv6("100.90.128.5/24", prefix),
        "fd50:616e:676f::645a:8005/120"
    );
    assert.equal(
        ipv4ToOverlayIpv6("100.90.128.5/32", prefix),
        "fd50:616e:676f::645a:8005/128"
    );
    assert.equal(ipv4ToOverlayIpv6("100.90.128.5/33", prefix), null);
});

test("mapping fails when turned off or given bad input", () => {
    assert.equal(ipv4ToOverlayIpv6("100.90.128.5", ""), null);
    assert.equal(ipv4ToOverlayIpv6("2001:db8::1", prefix), null);
    assert.equal(ipv4ToOverlayIpv6("100.90.128.256", prefix), null);
});

test("an overlay address maps back to its IPv4 address", () => {
    assert.equal(
        overlayIpv6ToIpv4("fd50:616e:676f::645a:8005", prefix),
        "100.90.128.5"
    );
    assert.equal(
        overlayIpv6ToIpv4(ipv4ToOverlayIpv6("203.0.113.77", prefix)!, prefix),
        "203.0.113.77"
    );
});

test("addresses outside the overlay prefix don't map back", () => {
    assert.equal(overlayIpv6ToIpv4("2001:db8::645a:8005", prefix), null);
    assert.equal(overlayIpv6ToIpv4("fd50:616e:676f:1::5", prefix), null);
    assert.equal(overlayIpv6ToIpv4("100.90.128.5", prefix), null);
    assert.equal(overlayIpv6ToIpv4("fd50:616e:676f::645a:8005", ""), null);
});

test("an overlay prefix is stored in canonical form", () => {
    assert.equal(
        normalizeOverlayPrefix("FD50:616E:676F:0:0:0:1:2/96"),
        "fd50:616e:676f::/96"
    );
    assert.equal(normalizeOverlayPrefix("fd50:616e:676f::/64"), null);
});

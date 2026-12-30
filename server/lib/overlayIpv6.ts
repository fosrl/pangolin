/**
 * IPv6 addresses on the client/site tunnel.
 *
 * Clients and sites get no IPv6 address of their own in the database.
 * Their tunnel IPv6 address is derived from their IPv4 one by putting the
 * IPv4 address in the low 32 bits of a /96 prefix (`orgs.ipv6_prefix` in the
 * config, fd50:616e:676f::/96 by default). So 100.90.128.5/24 becomes
 * fd50:616e:676f::645a:8005/120, and an IPv6 source address seen by a site
 * maps straight back to the client's IPv4 address.
 */

export const DEFAULT_IPV6_OVERLAY_PREFIX = "fd50:616e:676f::/96";

const IPV6_BITS = 128n;
const MAX_IPV6 = (1n << IPV6_BITS) - 1n;
const LOW_32 = (1n << 32n) - 1n;

function ipv4ToNumber(ip: string): number | null {
    const parts = ip.split(".");
    if (parts.length !== 4) {
        return null;
    }
    let n = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) {
            return null;
        }
        const octet = Number(part);
        if (octet > 255) {
            return null;
        }
        n = n * 256 + octet;
    }
    return n;
}

function numberToIpv4(n: number): string {
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/** Parses an IPv6 address (any valid textual form) into a 128-bit number. */
export function ipv6ToBigInt(ip: string): bigint | null {
    let address = ip.trim();
    if (address.startsWith("[") && address.endsWith("]")) {
        address = address.slice(1, -1);
    }
    if (address.includes("%")) {
        return null; // zone ids never appear in tunnel addresses
    }

    // a trailing dotted IPv4 part ("::ffff:1.2.3.4") is two groups
    const lastColon = address.lastIndexOf(":");
    if (lastColon !== -1 && address.slice(lastColon + 1).includes(".")) {
        const v4 = ipv4ToNumber(address.slice(lastColon + 1));
        if (v4 === null) {
            return null;
        }
        address =
            address.slice(0, lastColon + 1) +
            (v4 >>> 16).toString(16) +
            ":" +
            (v4 & 0xffff).toString(16);
    }

    const halves = address.split("::");
    if (halves.length > 2) {
        return null;
    }
    const parseGroups = (s: string): number[] | null => {
        if (s === "") {
            return [];
        }
        const groups: number[] = [];
        for (const g of s.split(":")) {
            if (!/^[0-9a-fA-F]{1,4}$/.test(g)) {
                return null;
            }
            groups.push(parseInt(g, 16));
        }
        return groups;
    };

    const head = parseGroups(halves[0]);
    const rest = halves.length === 2 ? parseGroups(halves[1]) : [];
    if (head === null || rest === null) {
        return null;
    }

    let groups: number[];
    if (halves.length === 2) {
        const given = head.length + rest.length;
        if (given > 7) {
            return null;
        }
        groups = [...head, ...new Array(8 - given).fill(0), ...rest];
    } else {
        if (head.length !== 8) {
            return null;
        }
        groups = head;
    }

    return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

/** Formats a 128-bit number as a compressed IPv6 address (RFC 5952). */
export function bigIntToIpv6(n: bigint): string {
    const groups: number[] = [];
    for (let i = 7; i >= 0; i--) {
        groups.push(Number((n >> BigInt(i * 16)) & 0xffffn));
    }

    // the longest run of two or more zero groups becomes "::"
    let bestStart = -1;
    let bestLen = 0;
    for (let i = 0; i < 8;) {
        if (groups[i] !== 0) {
            i++;
            continue;
        }
        let j = i;
        while (j < 8 && groups[j] === 0) {
            j++;
        }
        if (j - i > bestLen && j - i >= 2) {
            bestStart = i;
            bestLen = j - i;
        }
        i = j;
    }

    const hex = groups.map((g) => g.toString(16));
    if (bestStart === -1) {
        return hex.join(":");
    }
    const left = hex.slice(0, bestStart).join(":");
    const right = hex.slice(bestStart + bestLen).join(":");
    return `${left}::${right}`;
}

/**
 * Parses an overlay prefix: an IPv6 /96, returned as its network address.
 * Returns null for anything else, including the empty string that turns
 * IPv6 on the tunnel off.
 */
export function parseOverlayPrefix(prefix: string): bigint | null {
    const [address, length, ...extra] = prefix.trim().split("/");
    if (extra.length || length !== "96") {
        return null;
    }
    const base = ipv6ToBigInt(address);
    if (base === null) {
        return null;
    }
    return base & (MAX_IPV6 ^ LOW_32);
}

/**
 * An overlay prefix in canonical form ("FD50:616E:676F:0::1/96" gives
 * "fd50:616e:676f::/96"), or null if it isn't an IPv6 /96.
 */
export function normalizeOverlayPrefix(prefix: string): string | null {
    const base = parseOverlayPrefix(prefix);
    return base === null ? null : `${bigIntToIpv6(base)}/96`;
}

/**
 * The tunnel IPv6 address for an IPv4 address or CIDR. A CIDR keeps its
 * prefix length, shifted by 96 ("100.90.128.5/24" gives ".../120"); a bare
 * address stays bare. Returns null if either argument is invalid.
 */
export function ipv4ToOverlayIpv6(ipv4: string, prefix: string): string | null {
    const base = parseOverlayPrefix(prefix);
    if (base === null) {
        return null;
    }
    const [address, length, ...extra] = ipv4.trim().split("/");
    const v4 = ipv4ToNumber(address);
    if (v4 === null || extra.length) {
        return null;
    }
    const v6 = bigIntToIpv6(base | BigInt(v4));
    if (length === undefined) {
        return v6;
    }
    if (!/^\d{1,2}$/.test(length) || Number(length) > 32) {
        return null;
    }
    return `${v6}/${96 + Number(length)}`;
}

/**
 * Maps a tunnel IPv6 address back to the IPv4 address it was derived from,
 * or null if it isn't inside the overlay prefix.
 */
export function overlayIpv6ToIpv4(ipv6: string, prefix: string): string | null {
    const base = parseOverlayPrefix(prefix);
    const n = ipv6ToBigInt(ipv6);
    if (base === null || n === null) {
        return null;
    }
    if (n >> 32n !== base >> 32n) {
        return null;
    }
    return numberToIpv4(Number(n & LOW_32));
}

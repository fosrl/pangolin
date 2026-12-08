import dns from "node:dns";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

// Never reachable from tenant-controlled URLs: this host, the cloud metadata
// service (link-local), and non-unicast space.
const ALWAYS_BLOCKED = new Set([
    "unspecified",
    "loopback",
    "linkLocal",
    "broadcast",
    "multicast",
    "reserved"
]);

// Internal networks (private, unique-local, CGNAT and other special-use
// space) are only blocked when the server asks for it (SaaS): self-hosted
// installs often point AI providers at local models. Blocking is an
// allowlist of public unicast, so 6to4, Teredo, NAT64 and the like, which can
// carry an internal IPv4 address inside an IPv6 one, are refused too.

// Special-use blocks that ipaddr.js 1.x still reports as "unicast"
const NON_PUBLIC_UNICAST = [
    ipaddr.parseCIDR("198.18.0.0/15"), // benchmarking
    ipaddr.parseCIDR("64:ff9b:1::/48"), // local-use NAT64
    ipaddr.parseCIDR("100::/64"), // discard-only
    ipaddr.parseCIDR("fec0::/10") // deprecated site-local
];
// Only global unicast IPv6 space is routable on the internet
const IPV6_GLOBAL_UNICAST = ipaddr.parseCIDR("2000::/3");

function isPublicUnicast(addr: ipaddr.IPv4 | ipaddr.IPv6): boolean {
    if (addr.range() !== "unicast") {
        return false;
    }
    const inRange = (cidr: [ipaddr.IPv4 | ipaddr.IPv6, number]) => {
        const [base, bits] = cidr;
        if (addr.kind() !== base.kind()) {
            return false;
        }
        return addr.kind() === "ipv4"
            ? (addr as ipaddr.IPv4).match(base as ipaddr.IPv4, bits)
            : (addr as ipaddr.IPv6).match(base as ipaddr.IPv6, bits);
    };
    if (addr.kind() === "ipv6" && !inRange(IPV6_GLOBAL_UNICAST)) {
        return false;
    }
    return !NON_PUBLIC_UNICAST.some(inRange);
}

export type OutboundPolicy = {
    allowPrivate: boolean;
    // Hostnames that always resolve to Pangolin's own services
    reservedHostnames: string[];
};

/**
 * Reason a resolved address must not be dialled, or null if it is allowed.
 */
export function outboundAddressBlockReason(
    address: string,
    policy: OutboundPolicy
): string | null {
    const value = address.replace(/^\[|\]$/g, "");
    if (!ipaddr.isValid(value)) {
        return `not an IP address: ${address}`;
    }
    let addr = ipaddr.parse(value);
    if (addr.kind() === "ipv6" && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
        addr = (addr as ipaddr.IPv6).toIPv4Address();
    }
    const range = addr.range();
    if (ALWAYS_BLOCKED.has(range)) {
        return `${range} address ${addr.toString()} is not allowed`;
    }
    if (!policy.allowPrivate && !isPublicUnicast(addr)) {
        return `${range === "unicast" ? "non-public" : range} address ${addr.toString()} is not allowed`;
    }
    return null;
}

/**
 * Reason a URL's hostname must not be used, before DNS: reserved service
 * names and IP literals. Null means "resolve it and check the addresses".
 */
export function outboundHostBlockReason(
    hostname: string,
    policy: OutboundPolicy
): string | null {
    const host = hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "");
    if (!host) {
        return "missing hostname";
    }
    if (ipaddr.isValid(host)) {
        return outboundAddressBlockReason(host, policy);
    }
    if (host === "localhost" || host.endsWith(".localhost")) {
        return "localhost is not allowed";
    }
    // A public name always has a dot. Single-label names only resolve
    // through local search domains (e.g. Kubernetes services).
    if (!policy.allowPrivate && !host.includes(".")) {
        return "hostname must be a public domain name";
    }
    for (const reserved of policy.reservedHostnames) {
        const r = reserved.toLowerCase();
        if (host === r || host.endsWith(`.${r}`)) {
            return `${reserved} is not allowed`;
        }
    }
    return null;
}

export class OutboundUrlError extends Error {}

/**
 * Throws OutboundUrlError unless the URL is http(s) and every address its
 * host resolves to is allowed. Use at write time for a clear error; use
 * guardedLookup at request time so DNS changes cannot get around it.
 */
export async function assertSafeOutboundUrlWith(
    url: string,
    policy: OutboundPolicy
): Promise<void> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new OutboundUrlError("Invalid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new OutboundUrlError("Only http and https URLs are allowed");
    }
    const hostReason = outboundHostBlockReason(parsed.hostname, policy);
    if (hostReason) {
        throw new OutboundUrlError(`URL not allowed: ${hostReason}`);
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    let addresses: dns.LookupAddress[];
    try {
        addresses = await dns.promises.lookup(host, { all: true });
    } catch {
        throw new OutboundUrlError(`Could not resolve ${parsed.hostname}`);
    }
    for (const { address } of addresses) {
        const reason = outboundAddressBlockReason(address, policy);
        if (reason) {
            throw new OutboundUrlError(`URL not allowed: ${reason}`);
        }
    }
}

/**
 * A dns lookup for http.request/https.request that refuses to connect to a
 * blocked address, checked on the addresses actually used for the socket.
 */
export function guardedLookupWith(policy: OutboundPolicy): LookupFunction {
    return (hostname, options, callback) => {
        const hostReason = outboundHostBlockReason(hostname, policy);
        if (hostReason) {
            callback(
                new OutboundUrlError(`URL not allowed: ${hostReason}`),
                "",
                0
            );
            return;
        }
        dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) {
                callback(err, "", 0);
                return;
            }
            const list = addresses as dns.LookupAddress[];
            for (const { address } of list) {
                const reason = outboundAddressBlockReason(address, policy);
                if (reason) {
                    callback(
                        new OutboundUrlError(`URL not allowed: ${reason}`),
                        "",
                        0
                    );
                    return;
                }
            }
            if ((options as dns.LookupOptions).all) {
                (callback as any)(null, list);
            } else {
                callback(null, list[0].address, list[0].family);
            }
        });
    };
}

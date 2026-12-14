import dns from "node:dns";
import os from "node:os";
import ipaddr from "ipaddr.js";

// Hostnames of the services that run next to Pangolin in the standard
// install. A local site's targets are dialled by Traefik from inside that
// network, so pointing one at these would publish Pangolin's own internal
// API, AI gateway, Gerbil or Traefik on a tenant's public hostname.
const RESERVED_HOSTNAMES = [
    "localhost",
    "pangolin",
    "gerbil",
    "traefik",
    "badger"
];

// ipaddr.js ranges a local site target may use. Everything else (loopback,
// unspecified, link-local, broadcast, multicast, reserved, and the IPv6 forms
// that wrap an IPv4 address) is refused.
const ALLOWED_RANGES = new Set(["unicast", "private", "carrierGradeNat"]);
const ALLOWED_RANGES_V6 = new Set(["unicast", "uniqueLocal"]);

// IPv6 space that ipaddr.js 1.9.1 calls "unicast" but that is not ordinary
// unicast: IPv4-compatible (::/96), local-use NAT64, site-local and discard.
const BLOCKED_CIDRS_V6 = [
    "::/96",
    "64:ff9b:1::/48",
    "fec0::/10",
    "100::/64"
].map((c) => ipaddr.parseCIDR(c) as [ipaddr.IPv6, number]);

const LOOKUP_TIMEOUT_MS = 3000;
const LOOKUP_CACHE_TTL_MS = 30_000;
const SELF_CACHE_TTL_MS = 60_000;

/**
 * Resolves a hostname to its addresses. Returns [] when the name does not
 * exist, and throws when it could not be resolved (timeout, server failure).
 */
export type HostLookup = (hostname: string) => Promise<string[]>;

export type LocalSiteTargetOptions = {
    // `server.internal_hostname`, reserved next to the names above
    internalHostname?: string;
    // `flags.allow_local_site_internal_targets`: skip every check
    allowInternalTargets?: boolean;
    // Defaults to the system resolver (getaddrinfo, like Traefik's dialer)
    lookup?: HostLookup;
    // Addresses of Pangolin, Gerbil and Traefik. Defaults to this host's
    // interfaces plus the addresses of the reserved hostnames.
    selfAddresses?: Iterable<string>;
};

// Answers by hostname. `addresses` is null when the name could not be
// resolved and there was no earlier answer to keep.
const lookupCache = new Map<
    string,
    { addresses: string[] | null; expires: number }
>();
const lookupsInFlight = new Map<string, Promise<void>>();
let selfCache: { key: string; addresses: Set<string>; expires: number } | null =
    null;

const NOT_FOUND = new Set(["ENOTFOUND", "ENODATA"]);

async function resolveIntoCache(hostname: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let addresses: string[] | null;
    try {
        const results = await Promise.race([
            dns.promises.lookup(hostname, { all: true, verbatim: true }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error("lookup timed out")),
                    LOOKUP_TIMEOUT_MS
                );
            })
        ]);
        addresses = results.map((r) => r.address);
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        // A name that does not exist is not dialled to anything. Through a
        // resolver outage, keep the last answer rather than drop the target.
        addresses =
            code && NOT_FOUND.has(code)
                ? []
                : (lookupCache.get(hostname)?.addresses ?? null);
    } finally {
        clearTimeout(timer);
    }
    lookupCache.set(hostname, {
        addresses,
        expires: Date.now() + LOOKUP_CACHE_TTL_MS
    });
}

function refreshLookup(hostname: string): Promise<void> {
    let pending = lookupsInFlight.get(hostname);
    if (!pending) {
        pending = resolveIntoCache(hostname).finally(() =>
            lookupsInFlight.delete(hostname)
        );
        lookupsInFlight.set(hostname, pending);
    }
    return pending;
}

/**
 * getaddrinfo, like Traefik's dialer, with a cache. Every name is looked up
 * at most once per TTL: an expired answer is served while it is refreshed in
 * the background, so a slow name cannot hold up the Traefik config or fill
 * the libuv thread pool. Failures are cached too.
 */
async function systemLookup(hostname: string): Promise<string[]> {
    let entry = lookupCache.get(hostname);
    if (!entry) {
        await refreshLookup(hostname);
        entry = lookupCache.get(hostname)!;
    } else if (entry.expires <= Date.now()) {
        void refreshLookup(hostname);
    }
    if (entry.addresses === null) {
        throw new Error(`could not resolve ${hostname}`);
    }
    return entry.addresses;
}

// Pangolin's service names are looked up through c-ares, off the libuv
// thread pool, so a slow search domain cannot delay the target lookups.
const selfResolver = new dns.promises.Resolver({ timeout: 1000, tries: 1 });

async function resolveSelfName(hostname: string): Promise<string[]> {
    const [v4, v6] = await Promise.all([
        selfResolver.resolve4(hostname).catch(() => [] as string[]),
        selfResolver.resolve6(hostname).catch(() => [] as string[])
    ]);
    return [...v4, ...v6];
}

function reservedHostnames(internalHostname?: string): string[] {
    return [...RESERVED_HOSTNAMES, internalHostname]
        .filter((h): h is string => !!h)
        .map((h) => h.toLowerCase());
}

function parseAddress(value: string): ipaddr.IPv4 | ipaddr.IPv6 | null {
    const v = value.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    if (!ipaddr.isValid(v)) {
        return null;
    }
    let addr = ipaddr.parse(v);
    if (addr.kind() === "ipv6" && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
        addr = (addr as ipaddr.IPv6).toIPv4Address();
    }
    return addr;
}

function addressKey(addr: ipaddr.IPv4 | ipaddr.IPv6): string {
    return addr.kind() === "ipv6"
        ? (addr as ipaddr.IPv6).toNormalizedString()
        : addr.toString();
}

/**
 * Addresses that reach Pangolin itself: every interface of this host (the
 * container's addresses, or the host's with host networking) and whatever the
 * reserved hostnames resolve to (Gerbil, and Traefik in Gerbil's namespace).
 */
async function pangolinAddresses(
    internalHostname: string | undefined
): Promise<Set<string>> {
    const key = internalHostname ?? "";
    if (selfCache?.key === key && selfCache.expires > Date.now()) {
        return selfCache.addresses;
    }

    const raw: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const iface of list ?? []) {
            raw.push(iface.address);
        }
    }
    const names = new Set(
        reservedHostnames(internalHostname).filter((h) => h !== "localhost")
    );
    const resolved = await Promise.all([...names].map(resolveSelfName));
    raw.push(...resolved.flat());

    const addresses = new Set<string>();
    for (const a of raw) {
        const addr = parseAddress(a);
        if (addr) {
            addresses.add(addressKey(addr));
        }
    }

    selfCache = { key, addresses, expires: Date.now() + SELF_CACHE_TTL_MS };
    return addresses;
}

function addressError(
    addr: ipaddr.IPv4 | ipaddr.IPv6,
    self: Set<string>
): string | null {
    const range = addr.range();
    if (addr.kind() === "ipv4") {
        if (!ALLOWED_RANGES.has(range)) {
            return `Local site targets cannot point at ${range} addresses`;
        }
    } else {
        const v6 = addr as ipaddr.IPv6;
        if (
            !ALLOWED_RANGES_V6.has(range) ||
            BLOCKED_CIDRS_V6.some((cidr) => v6.match(cidr))
        ) {
            return `Local site targets cannot point at ${range === "unicast" ? "reserved" : range} addresses`;
        }
    }
    if (self.has(addressKey(addr))) {
        return `Local site targets cannot point at Pangolin's own addresses (${addr.toString()})`;
    }
    return null;
}

/**
 * Returns an error message if a target on a `local` site would reach
 * Pangolin itself (its internal API, Gerbil, Traefik or Badger), loopback,
 * link-local (cloud metadata) or other non-unicast space, or null if the
 * target is allowed. Hostnames are resolved and every address is checked.
 * Always null when `allowInternalTargets` is set.
 *
 * Traefik resolves a hostname again when it connects, so a name whose owner
 * changes its answer between this check and the connection (DNS rebinding)
 * is not caught here.
 */
export async function localSiteTargetError(
    target: string,
    options: LocalSiteTargetOptions = {}
): Promise<string | null> {
    if (options.allowInternalTargets) {
        return null;
    }

    const value = target
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "");
    if (!value) {
        return null;
    }

    const lookup = options.lookup ?? systemLookup;
    const self = options.selfAddresses
        ? new Set(
              [...options.selfAddresses]
                  .map(parseAddress)
                  .filter((a) => a !== null)
                  .map(addressKey)
          )
        : await pangolinAddresses(options.internalHostname);

    const literal = parseAddress(value);
    if (literal) {
        return addressError(literal, self);
    }

    for (const reserved of reservedHostnames(options.internalHostname)) {
        if (value === reserved || value.endsWith(`.${reserved}`)) {
            return `Local site targets cannot point at Pangolin's own services (${reserved})`;
        }
    }

    let addresses: string[];
    try {
        addresses = await lookup(value);
    } catch {
        return `Could not resolve ${value} to check it, try again`;
    }
    for (const address of addresses) {
        const addr = parseAddress(address);
        if (!addr) {
            continue;
        }
        const error = addressError(addr, self);
        if (error) {
            return `${error}: ${value} resolves to ${addr.toString()}`;
        }
    }

    return null;
}

/**
 * Checks many targets at once (for the Traefik config), resolving each
 * distinct value once. Maps every target to its error, or null if allowed.
 */
export async function localSiteTargetErrors(
    targets: string[],
    options: LocalSiteTargetOptions = {}
): Promise<Map<string, string | null>> {
    const unique = [...new Set(targets)];
    const errors = await Promise.all(
        unique.map((t) => localSiteTargetError(t, options))
    );
    return new Map(unique.map((t, i) => [t, errors[i]]));
}

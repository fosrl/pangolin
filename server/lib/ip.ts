import { db, SiteResource, siteResources, Transaction } from "@server/db";
import { clients, orgs, sites } from "@server/db";
import { and, eq, isNotNull } from "drizzle-orm";
import config from "@server/lib/config";
import z from "zod";
import logger from "@server/logger";
import semver from "semver";
import { createHash } from "crypto";
import { getValidCertificatesForDomains } from "@server/lib/certificates";
import { lockManager } from "#dynamic/lib/lock";
import { ipv4ToOverlayIpv6, overlayIpv6ToIpv4 } from "@server/lib/overlayIpv6";
import { getOrgIpv6Prefix } from "@server/lib/orgIpv6Prefix";

interface IPRange {
    start: bigint;
    end: bigint;
}

type IPVersion = 4 | 6;

/**
 * Detects IP version from address string
 */
function detectIpVersion(ip: string): IPVersion {
    return ip.includes(":") ? 6 : 4;
}

/**
 * Converts IPv4 or IPv6 address string to BigInt for numerical operations
 */
function ipToBigInt(ip: string): bigint {
    const version = detectIpVersion(ip);

    if (version === 4) {
        return ip.split(".").reduce((acc, octet) => {
            const num = parseInt(octet);
            if (isNaN(num) || num < 0 || num > 255) {
                throw new Error(`Invalid IPv4 octet: ${octet}`);
            }
            return BigInt.asUintN(64, (acc << BigInt(8)) + BigInt(num));
        }, BigInt(0));
    } else {
        // Handle IPv6
        // Expand :: notation
        let fullAddress = ip;
        if (ip.includes("::")) {
            const parts = ip.split("::");
            if (parts.length > 2)
                throw new Error("Invalid IPv6 address: multiple :: found");
            const missing =
                8 - (parts[0].split(":").length + parts[1].split(":").length);
            const padding = Array(missing).fill("0").join(":");
            fullAddress = `${parts[0]}:${padding}:${parts[1]}`;
        }

        return fullAddress.split(":").reduce((acc, hextet) => {
            const num = parseInt(hextet || "0", 16);
            if (isNaN(num) || num < 0 || num > 65535) {
                throw new Error(`Invalid IPv6 hextet: ${hextet}`);
            }
            return BigInt.asUintN(128, (acc << BigInt(16)) + BigInt(num));
        }, BigInt(0));
    }
}

/**
 * Converts BigInt to IP address string
 */
function bigIntToIp(num: bigint, version: IPVersion): string {
    if (version === 4) {
        const octets: number[] = [];
        for (let i = 0; i < 4; i++) {
            octets.unshift(Number(num & BigInt(255)));
            num = num >> BigInt(8);
        }
        return octets.join(".");
    } else {
        const hextets: string[] = [];
        for (let i = 0; i < 8; i++) {
            hextets.unshift(
                Number(num & BigInt(65535))
                    .toString(16)
                    .padStart(4, "0")
            );
            num = num >> BigInt(16);
        }
        // Compress zero sequences
        let maxZeroStart = -1;
        let maxZeroLength = 0;
        let currentZeroStart = -1;
        let currentZeroLength = 0;

        for (let i = 0; i < hextets.length; i++) {
            if (hextets[i] === "0000") {
                if (currentZeroStart === -1) currentZeroStart = i;
                currentZeroLength++;
                if (currentZeroLength > maxZeroLength) {
                    maxZeroLength = currentZeroLength;
                    maxZeroStart = currentZeroStart;
                }
            } else {
                currentZeroStart = -1;
                currentZeroLength = 0;
            }
        }

        if (maxZeroLength > 1) {
            hextets.splice(maxZeroStart, maxZeroLength, "");
            if (maxZeroStart === 0) hextets.unshift("");
            if (maxZeroStart + maxZeroLength === 8) hextets.push("");
        }

        return hextets
            .map((h) => (h === "0000" ? "0" : h.replace(/^0+/, "")))
            .join(":");
    }
}

/**
 * Parses an endpoint string (ip:port) handling both IPv4 and IPv6 addresses.
 * IPv6 addresses may be bracketed like [::1]:8080 or unbracketed like ::1:8080.
 * For unbracketed IPv6, the last colon-separated segment is treated as the port.
 *
 * @param endpoint The endpoint string to parse (e.g., "192.168.1.1:8080" or "[::1]:8080" or "2607:fea8::1:8080")
 * @returns An object with ip and port, or null if parsing fails
 */
export function parseEndpoint(
    endpoint: string
): { ip: string; port: number } | null {
    if (!endpoint) return null;

    // Check for bracketed IPv6 format: [ip]:port
    const bracketedMatch = endpoint.match(/^\[([^\]]+)\]:(\d+)$/);
    if (bracketedMatch) {
        const ip = bracketedMatch[1];
        const port = parseInt(bracketedMatch[2], 10);
        if (isNaN(port)) return null;
        return { ip, port };
    }

    // Check if this looks like IPv6 (contains multiple colons)
    const colonCount = (endpoint.match(/:/g) || []).length;

    if (colonCount > 1) {
        // This is IPv6 - the port is after the last colon
        const lastColonIndex = endpoint.lastIndexOf(":");
        const ip = endpoint.substring(0, lastColonIndex);
        const portStr = endpoint.substring(lastColonIndex + 1);
        const port = parseInt(portStr, 10);
        if (isNaN(port)) return null;
        return { ip, port };
    }

    // IPv4 format: ip:port
    if (colonCount === 1) {
        const [ip, portStr] = endpoint.split(":");
        const port = parseInt(portStr, 10);
        if (isNaN(port)) return null;
        return { ip, port };
    }

    return null;
}

/**
 * Formats an IP and port into a consistent endpoint string.
 * IPv6 addresses are wrapped in brackets for proper parsing.
 *
 * @param ip The IP address (IPv4 or IPv6)
 * @param port The port number
 * @returns Formatted endpoint string
 */
export function formatEndpoint(ip: string, port: number): string {
    // Check if this is IPv6 (contains colons)
    if (ip.includes(":")) {
        // Remove brackets if already present
        const cleanIp = ip.replace(/^\[|\]$/g, "");
        return `[${cleanIp}]:${port}`;
    }
    return `${ip}:${port}`;
}

/**
 * Converts CIDR to IP range
 */
export function cidrToRange(cidr: string): IPRange {
    const [ip, prefix] = cidr.split("/");
    const version = detectIpVersion(ip);
    const prefixBits = parseInt(prefix);
    const ipBigInt = ipToBigInt(ip);

    // Validate prefix length
    const maxPrefix = version === 4 ? 32 : 128;
    if (prefixBits < 0 || prefixBits > maxPrefix) {
        throw new Error(`Invalid prefix length for IPv${version}: ${prefix}`);
    }

    const shiftBits = BigInt(maxPrefix - prefixBits);
    const mask = BigInt.asUintN(
        version === 4 ? 64 : 128,
        (BigInt(1) << shiftBits) - BigInt(1)
    );
    const start = ipBigInt & ~mask;
    const end = start | mask;

    return { start, end };
}

/**
 * Rewrites a CIDR to its network address, e.g. 192.168.1.7/24 -> 192.168.1.0/24.
 */
export function normalizeCidr(cidr: string): string {
    const [ip, prefix] = cidr.split("/");
    const { start } = cidrToRange(cidr);
    return `${bigIntToIp(start, detectIpVersion(ip))}/${parseInt(prefix)}`;
}

/**
 * Finds the next available CIDR block given existing allocations
 * @param existingCidrs Array of existing CIDR blocks
 * @param blockSize Desired prefix length for the new block
 * @param startCidr Optional CIDR to start searching from
 * @returns Next available CIDR block or null if none found
 */
export function findNextAvailableCidr(
    existingCidrs: string[],
    blockSize: number,
    startCidr?: string
): string | null {
    if (!startCidr && existingCidrs.length === 0) {
        return null;
    }

    // If no existing CIDRs, use the IP version from startCidr
    const version = startCidr ? detectIpVersion(startCidr.split("/")[0]) : 4; // Default to IPv4 if no startCidr provided

    // Use appropriate default startCidr if none provided
    startCidr = startCidr || (version === 4 ? "0.0.0.0/0" : "::/0");

    // If there are existing CIDRs, ensure all are same version
    if (
        existingCidrs.length > 0 &&
        existingCidrs.some(
            (cidr) => detectIpVersion(cidr.split("/")[0]) !== version
        )
    ) {
        throw new Error("All CIDRs must be of the same IP version");
    }

    // Extract the network part from startCidr to ensure we stay in the right subnet
    const startCidrRange = cidrToRange(startCidr);

    // Convert existing CIDRs to ranges and sort them
    const existingRanges = existingCidrs
        .map((cidr) => cidrToRange(cidr))
        .sort((a, b) => (a.start < b.start ? -1 : 1));

    // Calculate block size
    const maxPrefix = version === 4 ? 32 : 128;
    const blockSizeBigInt = BigInt(1) << BigInt(maxPrefix - blockSize);

    // Start from the beginning of the given CIDR
    let current = startCidrRange.start;
    const maxIp = startCidrRange.end;

    // Iterate through existing ranges
    for (let i = 0; i <= existingRanges.length; i++) {
        const nextRange = existingRanges[i];

        // Align current to block size
        const alignedCurrent =
            current +
            ((blockSizeBigInt - (current % blockSizeBigInt)) % blockSizeBigInt);

        // Check if we've gone beyond the maximum allowed IP
        if (alignedCurrent + blockSizeBigInt - BigInt(1) > maxIp) {
            return null;
        }

        // If we're at the end of existing ranges or found a gap
        if (
            !nextRange ||
            alignedCurrent + blockSizeBigInt - BigInt(1) < nextRange.start
        ) {
            return `${bigIntToIp(alignedCurrent, version)}/${blockSize}`;
        }

        // If next range overlaps with our search space, move past it
        if (nextRange.end >= startCidrRange.start && nextRange.start <= maxIp) {
            // Move current pointer to after the current range
            current = nextRange.end + BigInt(1);
        }
    }

    return null;
}

/**
 * Checks if a given IP address is within a CIDR range
 * @param ip IP address to check
 * @param cidr CIDR range to check against
 * @returns boolean indicating if IP is within the CIDR range
 */
export function isIpInCidr(ip: string, cidr: string): boolean {
    const ipVersion = detectIpVersion(ip);
    const cidrVersion = detectIpVersion(cidr.split("/")[0]);

    // If IP versions don't match, the IP cannot be in the CIDR range
    if (ipVersion !== cidrVersion) {
        // throw new Erorr
        return false;
    }

    const ipBigInt = ipToBigInt(ip);
    const range = cidrToRange(cidr);
    return ipBigInt >= range.start && ipBigInt <= range.end;
}

/**
 * Checks if two CIDR ranges overlap
 * @param cidr1 First CIDR string
 * @param cidr2 Second CIDR string
 * @returns boolean indicating if the two CIDRs overlap
 */
export function doCidrsOverlap(cidr1: string, cidr2: string): boolean {
    const version1 = detectIpVersion(cidr1.split("/")[0]);
    const version2 = detectIpVersion(cidr2.split("/")[0]);
    if (version1 !== version2) {
        // Different IP versions cannot overlap
        return false;
    }
    const range1 = cidrToRange(cidr1);
    const range2 = cidrToRange(cidr2);

    // Overlap if the ranges intersect
    return range1.start <= range2.end && range2.start <= range1.end;
}

export async function getNextAvailableClientSubnet(
    orgId: string,
    transaction: Transaction | typeof db = db
): Promise<{ value: string; release: () => Promise<void> }> {
    const lockKey = `client-subnet-allocation:${orgId}`;
    const acquired = await lockManager.acquireLockWithRetry(lockKey, 6000);
    if (!acquired) {
        throw new Error(`Failed to acquire lock: ${lockKey}`);
    }
    const release = () => lockManager.releaseLock(lockKey, acquired);

    try {
        const [org] = await transaction
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, orgId));

        if (!org) {
            throw new Error(`Organization with ID ${orgId} not found`);
        }

        if (!org.subnet) {
            throw new Error(
                `Organization with ID ${orgId} has no subnet defined`
            );
        }

        const existingAddressesSites = await transaction
            .select({
                address: sites.address
            })
            .from(sites)
            .where(and(isNotNull(sites.address), eq(sites.orgId, orgId)));

        const existingAddressesClients = await transaction
            .select({
                address: clients.subnet
            })
            .from(clients)
            .where(and(isNotNull(clients.subnet), eq(clients.orgId, orgId)));

        const addresses = [
            ...existingAddressesSites.map(
                (site) => `${site.address?.split("/")[0]}/32`
            ), // we are overriding the 32 so that we pick individual addresses in the subnet of the org for the site and the client even though they are stored with the /block_size of the org
            ...existingAddressesClients.map(
                (client) => `${client.address.split("/")[0]}/32`
            )
        ].filter((address) => address !== null) as string[];

        const subnet = findNextAvailableCidr(addresses, 32, org.subnet); // pick the sites address in the org
        if (!subnet) {
            throw new Error("No available subnets remaining in space");
        }

        return { value: subnet, release };
    } catch (e) {
        await release();
        throw e;
    }
}

export async function getNextAvailableAliasAddress(
    orgId: string,
    trx: Transaction | typeof db = db
): Promise<{ value: string; release: () => Promise<void> }> {
    const lockKey = `alias-address-allocation:${orgId}`;
    const acquired = await lockManager.acquireLockWithRetry(lockKey, 6000);
    if (!acquired) {
        throw new Error(`Failed to acquire lock: ${lockKey}`);
    }
    const release = () => lockManager.releaseLock(lockKey, acquired);

    try {
        const [org] = await trx
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, orgId));

        if (!org) {
            throw new Error(`Organization with ID ${orgId} not found`);
        }

        if (!org.subnet) {
            throw new Error(
                `Organization with ID ${orgId} has no subnet defined`
            );
        }

        if (!org.utilitySubnet) {
            throw new Error(
                `Organization with ID ${orgId} has no utility subnet defined`
            );
        }

        const existingAddresses = await trx
            .select({
                aliasAddress: siteResources.aliasAddress
            })
            .from(siteResources)
            .where(
                and(
                    isNotNull(siteResources.aliasAddress),
                    eq(siteResources.orgId, orgId)
                )
            );

        const addresses = [
            ...existingAddresses.map(
                (site) => `${site.aliasAddress?.split("/")[0]}/32`
            ),
            // reserve a /29 for the dns server and other stuff
            `${org.utilitySubnet.split("/")[0]}/29`
        ].filter((address) => address !== null) as string[];

        let subnet = findNextAvailableCidr(addresses, 32, org.utilitySubnet);
        if (!subnet) {
            throw new Error("No available subnets remaining in space");
        }

        // remove the cidr
        subnet = subnet.split("/")[0];

        return { value: subnet, release };
    } catch (e) {
        await release();
        throw e;
    }
}

export async function getNextAvailableOrgSubnet(): Promise<{
    value: string;
    release: () => Promise<void>;
}> {
    const lockKey = "org-subnet-allocation";
    const acquired = await lockManager.acquireLockWithRetry(lockKey, 6000);
    if (!acquired) {
        throw new Error(`Failed to acquire lock: ${lockKey}`);
    }
    const release = () => lockManager.releaseLock(lockKey, acquired);

    try {
        const existingAddresses = await db
            .select({
                subnet: orgs.subnet
            })
            .from(orgs)
            .where(isNotNull(orgs.subnet));

        const addresses = existingAddresses.map((org) => org.subnet!);

        const subnet = findNextAvailableCidr(
            addresses,
            config.getRawConfig().orgs.block_size,
            config.getRawConfig().orgs.subnet_group
        );
        if (!subnet) {
            throw new Error("No available subnets remaining in space");
        }

        return { value: subnet, release };
    } catch (e) {
        await release();
        throw e;
    }
}

const cidrSchema = z.union([z.cidrv4(), z.cidrv6()]);
const ipSchema = z.union([z.ipv4(), z.ipv6()]);

/**
 * An org's IPv6 prefix (orgs.ipv6Prefix), the /96 its clients' and sites'
 * tunnel IPv6 addresses are derived from. Null or empty means IPv6 over the
 * tunnel is off for the org.
 */
export type OrgIpv6Prefix = string | null | undefined;

/**
 * The tunnel IPv6 address for a client's or site's IPv4 address or CIDR
 * (see server/lib/overlayIpv6.ts), keeping the prefix length. Undefined when
 * the org has IPv6 over the tunnel off or the input isn't IPv4.
 */
export function getTunnelIpv6(
    ipv4: string | null | undefined,
    ipv6Prefix: OrgIpv6Prefix
): string | undefined {
    if (!ipv4 || !ipv6Prefix) {
        return undefined;
    }
    return ipv4ToOverlayIpv6(ipv4, ipv6Prefix) ?? undefined;
}

/**
 * A client's or site's tunnel IPv6 address without the prefix length, as
 * shown next to its IPv4 address. Undefined as for getTunnelIpv6.
 */
export function getTunnelIpv6Address(
    ipv4: string | null | undefined,
    ipv6Prefix: OrgIpv6Prefix
): string | undefined {
    return getTunnelIpv6(ipv4?.split("/")[0], ipv6Prefix);
}

/**
 * The /128 host prefix of a client's or site's tunnel IPv6 address, from
 * its IPv4 address or CIDR. Undefined as for getTunnelIpv6.
 */
export function getTunnelIpv6HostPrefix(
    ipv4: string | null | undefined,
    ipv6Prefix: OrgIpv6Prefix
): string | undefined {
    const v6 = getTunnelIpv6Address(ipv4, ipv6Prefix);
    return v6 ? `${v6}/128` : undefined;
}

/**
 * Maps an address seen on the tunnel back to the IPv4 tunnel address it
 * stands for: a tunnel IPv6 address gives its IPv4 address, and anything
 * else is returned as is.
 */
export function tunnelAddressToIpv4(
    address: string,
    ipv6Prefix: OrgIpv6Prefix
): string {
    if (!ipv6Prefix || !address.includes(":")) {
        return address;
    }
    return overlayIpv6ToIpv4(address, ipv6Prefix) ?? address;
}

/**
 * The allowed IPs of a client's WireGuard peer on a site: its IPv4 tunnel
 * address and, when the org has IPv6 over the tunnel on, its IPv6 one.
 */
export function getClientPeerAllowedIps(
    clientSubnet: string,
    ipv6Prefix: OrgIpv6Prefix
): string[] {
    const allowedIps = [`${clientSubnet.split("/")[0]}/32`];
    const v6 = getTunnelIpv6HostPrefix(clientSubnet, ipv6Prefix);
    if (v6) {
        allowedIps.push(v6);
    }
    return allowedIps;
}

/**
 * Whether an IPv6 destination (an address or a CIDR) overlaps the org's
 * IPv6 prefix. Clients and sites own those addresses, so a resource can't
 * use them. False for IPv4 destinations and when IPv6 over the tunnel is
 * off.
 */
export function overlapsTunnelIpv6Prefix(
    destination: string | null | undefined,
    ipv6Prefix: OrgIpv6Prefix
): boolean {
    if (!ipv6Prefix || !destination || !destination.includes(":")) {
        return false;
    }
    const cidr = destination.includes("/")
        ? destination
        : hostPrefix(destination);
    if (!cidrSchema.safeParse(cidr).success) {
        return false;
    }
    return doCidrsOverlap(cidr, ipv6Prefix);
}

/**
 * The IP part of an "ip", "ip:port" or "[ipv6]:port" address. A bare IPv6
 * address (more than one colon, no brackets) is returned whole.
 */
export function addressHost(addr: string): string {
    if (addr.startsWith("[")) {
        const end = addr.indexOf("]");
        return end === -1 ? addr : addr.slice(1, end);
    }
    const parts = addr.split(":");
    return parts.length === 2 ? parts[0] : addr;
}

/**
 * The client IPv4 tunnel address behind a source address newt logged
 * ("ip:port", "[ipv6]:port" or a bare ip): a tunnel IPv6 address maps back
 * to the IPv4 address it was derived from.
 */
export function tunnelSourceAddrToIpv4(
    addr: string,
    ipv6Prefix: OrgIpv6Prefix
): string {
    return tunnelAddressToIpv4(addressHost(addr), ipv6Prefix);
}

/** "ip/32" for an IPv4 address, "ip/128" for an IPv6 one. */
export function hostPrefix(ip: string): string {
    return `${ip}/${ip.includes(":") ? 128 : 32}`;
}

/**
 * The source prefixes a client's traffic to destPrefix arrives with at the
 * site: its IPv4 tunnel address for an IPv4 destination, its IPv6 tunnel
 * address for an IPv6 one (none when the org has IPv6 over the tunnel off).
 */
function clientSourcePrefixes(
    clientSubnet: string,
    destPrefix: string,
    ipv6Prefix: OrgIpv6Prefix
): string[] {
    if (destPrefix.includes(":")) {
        const v6 = getTunnelIpv6HostPrefix(clientSubnet, ipv6Prefix);
        return v6 ? [v6] : [];
    }
    return [`${clientSubnet.split("/")[0]}/32`];
}

/**
 * Gateway (exit node) resources route everything through the site. Their
 * destination is 0.0.0.0/0; when the org has IPv6 over the tunnel on, ::/0
 * goes through the site as well.
 */
function gatewayDestinations(
    destination: string,
    ipv6Prefix: OrgIpv6Prefix
): string[] {
    if (destination === "0.0.0.0/0" && ipv6Prefix) {
        return [destination, "::/0"];
    }
    return [destination];
}

export function generateRemoteSubnets(
    allSiteResources: SiteResource[]
): string[] {
    const remoteSubnets = allSiteResources
        .filter((sr) => {
            if (!sr.enabled) return false;
            if (!sr.destination) return false;

            // we purposely filter out the gateway resource here because we add it manually on the client
            if (sr.mode === "cidr") {
                // check if its a valid CIDR using zod
                const parseResult = cidrSchema.safeParse(sr.destination);
                return parseResult.success;
            }
            if (sr.mode === "host" || sr.mode === "ssh") {
                // check if its a valid IP using zod
                const parseResult = ipSchema.safeParse(sr.destination);
                return parseResult.success;
            }
            return false;
        })
        .flatMap((sr) => {
            if (sr.mode === "cidr") {
                // the client routes the cidr alias to the same site as the
                // destination; newt maps it back onto the destination
                if (
                    sr.cidrAlias &&
                    cidrSchema.safeParse(sr.cidrAlias).success
                ) {
                    return [sr.destination, sr.cidrAlias];
                }
                return [sr.destination];
            }
            if (sr.mode === "host" || sr.mode === "ssh") {
                return [hostPrefix(sr.destination!)];
            }
            return []; // This should never be reached due to filtering, but satisfies TypeScript
        })
        .filter((subnet): subnet is string => !!subnet); // Remove invalid values just to be safe
    // remove duplicates
    return Array.from(new Set(remoteSubnets));
}

/**
 * Remote subnets to take off a client that loses access to a site resource.
 * When another resource on the same site still uses the destination, the
 * destination stays but the cidr alias, which belongs to this resource
 * alone, is still removed.
 */
export function generateRemoteSubnetsToRemove(
    siteResource: SiteResource,
    destinationStillInUse: boolean
): string[] {
    const subnets = generateRemoteSubnets([siteResource]);
    if (!destinationStillInUse) {
        return subnets;
    }
    return subnets.filter(
        (subnet) =>
            !!siteResource.cidrAlias &&
            subnet === siteResource.cidrAlias &&
            subnet !== siteResource.destination
    );
}

/**
 * The remote subnet changes to send a client when a site resource is updated
 * in place. Olm adds the new subnets before removing the old ones, so a
 * subnet in both lists would end up removed; only the real differences are
 * sent.
 */
export function diffRemoteSubnetsForUpdate(
    existingSiteResource: SiteResource,
    updatedSiteResource: SiteResource,
    oldDestinationStillInUse: boolean
): { oldRemoteSubnets: string[]; newRemoteSubnets: string[] } {
    const oldSubnets = generateRemoteSubnetsToRemove(
        existingSiteResource,
        oldDestinationStillInUse
    );
    const currentOldSubnets = generateRemoteSubnets([existingSiteResource]);
    const newSubnets = generateRemoteSubnets([updatedSiteResource]);
    return {
        oldRemoteSubnets: oldSubnets.filter((s) => !newSubnets.includes(s)),
        newRemoteSubnets: newSubnets.filter(
            (s) => !currentOldSubnets.includes(s)
        )
    };
}

export type Alias = { alias: string | null; aliasAddress: string | null };

export function generateAliasConfig(
    allSiteResources: SiteResource[],
    overrideIp?: string
): Alias[] {
    return allSiteResources
        .filter(
            (sr) =>
                sr.enabled &&
                sr.aliasAddress &&
                ((sr.alias && (sr.mode == "host" || sr.mode == "ssh")) ||
                    (sr.fullDomain && sr.mode == "http"))
        )
        .map((sr) => ({
            alias: sr.alias || sr.fullDomain,
            aliasAddress: overrideIp || sr.aliasAddress
        }));
}

export type SubnetProxyTarget = {
    sourcePrefix: string; // must be a cidr
    destPrefix: string; // must be a cidr
    disableIcmp?: boolean;
    rewriteTo?: string; // must be a cidr
    portRange?: {
        min: number;
        max: number;
        protocol: "tcp" | "udp";
    }[];
};

export function generateSubnetProxyTargets(
    siteResource: SiteResource,
    clients: {
        clientId: number;
        pubKey: string | null;
        subnet: string | null;
    }[],
    ipv6Prefix: OrgIpv6Prefix = null
): SubnetProxyTarget[] {
    const targets: SubnetProxyTarget[] = [];

    if (clients.length === 0) {
        logger.debug(
            `No clients have access to site resource ${siteResource.siteResourceId}, skipping target generation.`
        );
        return [];
    }

    for (const clientSite of clients) {
        if (!clientSite.subnet) {
            logger.debug(
                `Client ${clientSite.clientId} has no subnet, skipping for site resource ${siteResource.siteResourceId}.`
            );
            continue;
        }

        if (!siteResource.destination) {
            continue;
        }

        const subnet = clientSite.subnet;
        const portRange = [
            ...parsePortRangeString(siteResource.tcpPortRangeString, "tcp"),
            ...parsePortRangeString(siteResource.udpPortRangeString, "udp")
        ];
        const disableIcmp = siteResource.disableIcmp ?? false;

        if (siteResource.mode == "host" || siteResource.mode == "ssh") {
            let destination = siteResource.destination;
            // check if this is a valid ip
            if (ipSchema.safeParse(destination).success) {
                destination = hostPrefix(destination);

                for (const sourcePrefix of clientSourcePrefixes(
                    subnet,
                    destination,
                    ipv6Prefix
                )) {
                    targets.push({
                        sourcePrefix,
                        destPrefix: destination,
                        portRange,
                        disableIcmp
                    });
                }
            }

            if (siteResource.alias && siteResource.aliasAddress) {
                // also push a match for the alias address
                const aliasPrefix = hostPrefix(siteResource.aliasAddress);
                for (const sourcePrefix of clientSourcePrefixes(
                    subnet,
                    aliasPrefix,
                    ipv6Prefix
                )) {
                    targets.push({
                        sourcePrefix,
                        destPrefix: aliasPrefix,
                        rewriteTo: destination!,
                        portRange,
                        disableIcmp
                    });
                }
            }
        } else if (siteResource.mode == "cidr") {
            for (const sourcePrefix of clientSourcePrefixes(
                subnet,
                siteResource.destination!,
                ipv6Prefix
            )) {
                targets.push({
                    sourcePrefix,
                    destPrefix: siteResource.destination!,
                    portRange,
                    disableIcmp
                });
            }
        }
    }

    // print a nice representation of the targets
    // logger.debug(
    //     `Generated subnet proxy targets for: ${JSON.stringify(targets, null, 2)}`
    // );

    return targets;
}

export type SubnetProxyTargetV2 = {
    sourcePrefixes: string[]; // must be cidrs
    destPrefix: string; // must be a cidr
    disableIcmp?: boolean;
    rewriteTo?: string; // must be a cidr
    portRange?: {
        min: number;
        max: number;
        protocol: "tcp" | "udp";
    }[];
    resourceId?: number;
    protocol?: "http" | "https"; // if set, this target only applies to the specified protocol
    httpTargets?: HTTPTarget[];
    tlsCert?: string;
    tlsKey?: string;
    tlsCertId?: string; // references an entry in the sync message's top-level `certs` array instead of inlining tlsCert/tlsKey
};

export type CertRef = { id: string; cert: string; key: string };

/**
 * Replaces each target's inline tlsCert/tlsKey with a tlsCertId reference
 * into a deduplicated certs array, so that many targets sharing the same
 * certificate (e.g. a wildcard cert used by thousands of site resources)
 * only need that certificate sent once per sync message.
 */
export function dedupeCertsForTargets(targetsV2: SubnetProxyTargetV2[]): {
    targets: SubnetProxyTargetV2[];
    certs: CertRef[];
} {
    const idByContent = new Map<string, string>();
    const certs: CertRef[] = [];

    const targets = targetsV2.map((target) => {
        if (!target.tlsCert || !target.tlsKey) {
            return target;
        }

        const contentKey = `${target.tlsCert}|${target.tlsKey}`;
        let id = idByContent.get(contentKey);
        if (!id) {
            id = createHash("sha1")
                .update(contentKey)
                .digest("hex")
                .slice(0, 16);
            idByContent.set(contentKey, id);
            certs.push({ id, cert: target.tlsCert, key: target.tlsKey });
        }

        const { tlsCert, tlsKey, ...rest } = target;
        return { ...rest, tlsCertId: id };
    });

    return { targets, certs };
}

export type HTTPTarget = {
    destAddr: string; // must be an IP or hostname
    destPort: number;
    scheme: "http" | "https";
};

export type CertByDomain = Map<string, { certFile: string; keyFile: string }>;

/**
 * Fetches the TLS certificates for every enabled, SSL-enabled HTTP site
 * resource's fullDomain in a single batched call, instead of one call per
 * resource. Many resources commonly resolve to the very same certificate
 * (e.g. a wildcard covering the org's domain), so batching turns what would
 * be N concurrent DB/cache round-trips into one, and a lookup failure fails
 * loudly for the whole batch rather than silently dropping the cert on a
 * random subset of otherwise-identical resources under load.
 */
export async function batchFetchCertsForSiteResources(
    allSiteResources: SiteResource[]
): Promise<CertByDomain> {
    const domains = new Set(
        allSiteResources
            .filter(
                (r) => r.enabled && r.mode === "http" && r.ssl && r.fullDomain
            )
            .map((r) => r.fullDomain as string)
    );

    const certByDomain: CertByDomain = new Map();
    if (domains.size === 0) {
        return certByDomain;
    }

    try {
        const certResults = await getValidCertificatesForDomains(domains, true);
        for (const cert of certResults) {
            if (cert.certFile && cert.keyFile) {
                certByDomain.set(cert.queriedDomain, {
                    certFile: cert.certFile,
                    keyFile: cert.keyFile
                });
            }
        }
    } catch (err) {
        logger.error(
            `Failed to batch-retrieve certificates for ${domains.size} domain(s): ${err}`
        );
    }

    return certByDomain;
}

export async function generateSubnetProxyTargetV2(
    siteResource: SiteResource,
    clients: {
        clientId: number;
        pubKey: string | null;
        subnet: string | null;
    }[],
    certByDomain?: CertByDomain,
    // the org's IPv6 prefix; looked up from the resource's org when left out
    ipv6Prefix?: OrgIpv6Prefix
): Promise<SubnetProxyTargetV2[] | undefined> {
    if (!siteResource.enabled) {
        logger.debug(
            `Site resource ${siteResource.siteResourceId} is disabled, skipping target generation.`
        );
        return;
    }

    if (clients.length === 0) {
        logger.debug(
            `No clients have access to site resource ${siteResource.siteResourceId}, skipping target generation.`
        );
        return;
    }

    if (!siteResource.destination) {
        // ssh can have no destination
        return;
    }

    const targets: SubnetProxyTargetV2[] = [];
    const orgIpv6Prefix =
        ipv6Prefix === undefined
            ? await getOrgIpv6Prefix(siteResource.orgId)
            : ipv6Prefix;

    const portRange = [
        ...parsePortRangeString(siteResource.tcpPortRangeString, "tcp"),
        ...parsePortRangeString(siteResource.udpPortRangeString, "udp")
    ];
    const disableIcmp = siteResource.disableIcmp ?? false;

    if (siteResource.mode == "host" || siteResource.mode == "ssh") {
        let destination = siteResource.destination;
        // check if this is a valid ip
        if (ipSchema.safeParse(destination).success) {
            destination = hostPrefix(destination);

            targets.push({
                sourcePrefixes: [],
                destPrefix: destination,
                portRange,
                disableIcmp,
                resourceId: siteResource.siteResourceId
            });
        }

        if (siteResource.alias && siteResource.aliasAddress) {
            // also push a match for the alias address
            targets.push({
                sourcePrefixes: [],
                destPrefix: hostPrefix(siteResource.aliasAddress),
                rewriteTo: destination!,
                portRange,
                disableIcmp,
                resourceId: siteResource.siteResourceId
            });
        }
    } else if (siteResource.mode == "cidr" || siteResource.mode == "gateway") {
        const destinations =
            siteResource.mode == "gateway"
                ? gatewayDestinations(siteResource.destination, orgIpv6Prefix)
                : [siteResource.destination];
        for (const destPrefix of destinations) {
            targets.push({
                sourcePrefixes: [],
                destPrefix,
                portRange,
                disableIcmp,
                resourceId: siteResource.siteResourceId
            });
        }

        if (
            siteResource.mode == "cidr" &&
            siteResource.cidrAlias &&
            cidrSchema.safeParse(siteResource.cidrAlias).success
        ) {
            // traffic to the alias range is mapped host-for-host onto the
            // destination range by newt (both are the same size)
            targets.push({
                sourcePrefixes: [],
                destPrefix: siteResource.cidrAlias,
                rewriteTo: siteResource.destination!,
                portRange,
                disableIcmp,
                resourceId: siteResource.siteResourceId
            });
        }
    } else if (siteResource.mode == "http") {
        let destination = siteResource.destination;
        // check if this is a valid ip
        if (ipSchema.safeParse(destination).success) {
            destination = hostPrefix(destination);
        }

        if (
            !siteResource.aliasAddress ||
            !siteResource.destinationPort ||
            !siteResource.scheme ||
            !siteResource.fullDomain
        ) {
            logger.debug(
                `Site resource ${siteResource.siteResourceId} is in HTTP mode but is missing alias or alias address or destinationPort or scheme, skipping alias target generation.`
            );
            return;
        }
        // also push a match for the alias address
        let tlsCert: string | undefined;
        let tlsKey: string | undefined;

        if (siteResource.ssl && siteResource.fullDomain) {
            if (certByDomain) {
                // Caller batch-fetched certs for all resources up front (the
                // common, high-scale path) — just look up this resource's
                // domain rather than issuing its own DB/cache round-trip.
                const cert = certByDomain.get(siteResource.fullDomain);
                if (cert) {
                    tlsCert = cert.certFile;
                    tlsKey = cert.keyFile;
                } else {
                    logger.warn(
                        `No valid certificate found for SSL site resource ${siteResource.siteResourceId} with domain ${siteResource.fullDomain}`
                    );
                }
            } else {
                // No batched map supplied by the caller — fall back to a
                // single-domain lookup for this resource alone.
                try {
                    const certs = await getValidCertificatesForDomains(
                        new Set([siteResource.fullDomain]),
                        true
                    );
                    if (
                        certs.length > 0 &&
                        certs[0].certFile &&
                        certs[0].keyFile
                    ) {
                        tlsCert = certs[0].certFile;
                        tlsKey = certs[0].keyFile;
                    } else {
                        logger.warn(
                            `No valid certificate found for SSL site resource ${siteResource.siteResourceId} with domain ${siteResource.fullDomain}`
                        );
                    }
                } catch (err) {
                    logger.error(
                        `Failed to retrieve certificate for site resource ${siteResource.siteResourceId} domain ${siteResource.fullDomain}: ${err}`
                    );
                }
            }
        }

        targets.push({
            sourcePrefixes: [],
            destPrefix: `${siteResource.aliasAddress}/32`,
            portRange,
            disableIcmp,
            resourceId: siteResource.siteResourceId,
            protocol: siteResource.ssl ? "https" : "http",
            httpTargets: [
                {
                    destAddr: siteResource.destination!,
                    destPort: siteResource.destinationPort,
                    scheme: siteResource.scheme
                }
            ],
            ...(tlsCert && tlsKey ? { tlsCert, tlsKey } : {})
        });
    }

    if (targets.length == 0) {
        return;
    }

    for (const target of targets) {
        for (const clientSite of clients) {
            if (!clientSite.subnet) {
                logger.debug(
                    `Client ${clientSite.clientId} has no subnet, skipping for site resource ${siteResource.siteResourceId}.`
                );
                continue;
            }

            // add the client's tunnel address, of the destination's
            // family, to the source prefixes
            target.sourcePrefixes.push(
                ...clientSourcePrefixes(
                    clientSite.subnet,
                    target.destPrefix,
                    orgIpv6Prefix
                )
            );
        }
    }

    // print a nice representation of the targets
    // logger.debug(
    //     `Generated subnet proxy targets for: ${JSON.stringify(targets, null, 2)}`
    // );

    return targets;
}

/**
 * Whether a target maps a whole range onto another range (a cidr alias).
 * Newt versions before cidr alias support resolve a range rewriteTo to the
 * range's first address, so these targets must not be sent to them.
 */
export function isCidrAliasTarget(
    target: SubnetProxyTarget | SubnetProxyTargetV2
): boolean {
    if (!target.rewriteTo) {
        return false;
    }
    const [ip, prefix] = target.destPrefix.split("/");
    if (prefix === undefined) {
        return false;
    }
    const maxPrefix = detectIpVersion(ip) === 4 ? 32 : 128;
    return parseInt(prefix, 10) < maxPrefix;
}

export function stripCidrAliasTargets<
    T extends SubnetProxyTarget | SubnetProxyTargetV2
>(targets: T[]): T[] {
    return targets.filter((target) => !isCidrAliasTarget(target));
}

/**
 * Converts a SubnetProxyTargetV2 to an array of SubnetProxyTarget (v1)
 * by expanding each source prefix into its own target entry.
 * @param targetV2 - The v2 target to convert
 * @returns Array of v1 SubnetProxyTarget objects
 */
export function convertSubnetProxyTargetsV2ToV1(
    targetsV2: SubnetProxyTargetV2[]
): SubnetProxyTarget[] {
    return targetsV2.flatMap((targetV2) =>
        targetV2.sourcePrefixes.map((sourcePrefix) => ({
            sourcePrefix,
            destPrefix: targetV2.destPrefix,
            ...(targetV2.disableIcmp !== undefined && {
                disableIcmp: targetV2.disableIcmp
            }),
            ...(targetV2.rewriteTo !== undefined && {
                rewriteTo: targetV2.rewriteTo
            }),
            ...(targetV2.portRange !== undefined && {
                portRange: targetV2.portRange
            })
        }))
    );
}

// Custom schema for validating port range strings
// Format: "80,443,8000-9000" or "*" for all ports, or empty string
export const portRangeStringSchema = z
    .string()
    .optional()
    .refine(
        (val) => {
            if (!val || val.trim() === "" || val.trim() === "*") {
                return true;
            }

            // Split by comma and validate each part
            const parts = val.split(",").map((p) => p.trim());

            for (const part of parts) {
                if (part === "") {
                    return false; // empty parts not allowed
                }

                // Check if it's a range (contains dash)
                if (part.includes("-")) {
                    const [start, end] = part.split("-").map((p) => p.trim());

                    // Both parts must be present
                    if (!start || !end) {
                        return false;
                    }

                    const startPort = parseInt(start, 10);
                    const endPort = parseInt(end, 10);

                    // Must be valid numbers
                    if (isNaN(startPort) || isNaN(endPort)) {
                        return false;
                    }

                    // Must be valid port range (1-65535)
                    if (
                        startPort < 1 ||
                        startPort > 65535 ||
                        endPort < 1 ||
                        endPort > 65535
                    ) {
                        return false;
                    }

                    // Start must be <= end
                    if (startPort > endPort) {
                        return false;
                    }
                } else {
                    // Single port
                    const port = parseInt(part, 10);

                    // Must be a valid number
                    if (isNaN(port)) {
                        return false;
                    }

                    // Must be valid port range (1-65535)
                    if (port < 1 || port > 65535) {
                        return false;
                    }
                }
            }

            return true;
        },
        {
            message:
                'Port range must be "*" for all ports, or a comma-separated list of ports and ranges (e.g., "80,443,8000-9000"). Ports must be between 1 and 65535, and ranges must have start <= end.'
        }
    )
    .openapi({
        type: "string",
        description:
            'Port range string. Use "*" for all ports, a comma-separated list of ports, or ranges (e.g., "80,443,8000-9000"). Ports must be between 1 and 65535.',
        example: "80,443,8000-9000"
    });

/**
 * Parses a port range string into an array of port range objects
 * @param portRangeStr - Port range string (e.g., "80,443,8000-9000", "*", or "")
 * @param protocol - Protocol to use for all ranges (default: "tcp")
 * @returns Array of port range objects with min, max, and protocol fields
 */
export function parsePortRangeString(
    portRangeStr: string | undefined | null,
    protocol: "tcp" | "udp" = "tcp"
): { min: number; max: number; protocol: "tcp" | "udp" }[] {
    // Handle undefined or empty string - insert dummy value with port 0
    if (!portRangeStr || portRangeStr.trim() === "") {
        return [{ min: 0, max: 0, protocol }];
    }

    // Handle wildcard - return empty array (all ports allowed)
    if (portRangeStr.trim() === "*") {
        return [];
    }

    const result: { min: number; max: number; protocol: "tcp" | "udp" }[] = [];
    const parts = portRangeStr.split(",").map((p) => p.trim());

    for (const part of parts) {
        if (part.includes("-")) {
            // Range
            const [start, end] = part.split("-").map((p) => p.trim());
            const startPort = parseInt(start, 10);
            const endPort = parseInt(end, 10);
            result.push({ min: startPort, max: endPort, protocol });
        } else {
            // Single port
            const port = parseInt(part, 10);
            result.push({ min: port, max: port, protocol });
        }
    }

    return result;
}

export function stripPortFromHost(ip: string, badgerVersion?: string): string {
    const isNewerBadger =
        badgerVersion &&
        semver.valid(badgerVersion) &&
        semver.gte(badgerVersion, "1.3.1");

    if (isNewerBadger) {
        return ip;
    }

    if (ip.startsWith("[") && ip.includes("]")) {
        // if brackets are found, extract the IPv6 address from between the brackets
        const ipv6Match = ip.match(/\[(.*?)\]/);
        if (ipv6Match) {
            return ipv6Match[1];
        }
    }

    // Check if it looks like IPv4 (contains dots and matches IPv4 pattern)
    // IPv4 format: x.x.x.x where x is 0-255
    const ipv4Pattern = /^(\d{1,3}\.){3}\d{1,3}/;
    if (ipv4Pattern.test(ip)) {
        const lastColonIndex = ip.lastIndexOf(":");
        if (lastColonIndex !== -1) {
            return ip.substring(0, lastColonIndex);
        }
    }

    // Return as is
    return ip;
}

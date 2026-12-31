/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { clientSitesAssociationsCache, clients, db } from "@server/db";
import logger from "@server/logger";
import { addressHost, tunnelAddressToIpv4 } from "@server/lib/ip";
import { and, eq, inArray } from "drizzle-orm";

export type ResolvedClient = {
    clientId: number;
    userId: string | null;
    clientEndpoint: string | null;
};

/**
 * The IP part of a source address newt logged: the port is stripped
 * ("100.90.128.1:38004" gives "100.90.128.1", "[fd50::1]:38004" gives
 * "fd50::1"). The map resolveClientsBySourceAddr returns is keyed by it.
 */
export function sourceAddrToIp(addr: string): string {
    return addressHost(addr);
}

/**
 * Map the source addresses newt saw on its tunnel to the clients that own
 * them. A source address is the client's IP on the WireGuard network, which
 * is the IP portion of the client's subnet (stored with the org's CIDR
 * suffix, e.g. "100.90.128.5/16"), so we rebuild that exact string and do a
 * targeted IN query. A tunnel IPv6 source is first mapped back to the IPv4
 * address it was derived from with the org's IPv6 prefix. The returned map
 * is keyed by IP without port (see sourceAddrToIp), IPv6 sources included.
 */
export async function resolveClientsBySourceAddr({
    orgId,
    orgSubnet,
    orgIpv6Prefix,
    siteId,
    sourceAddrs
}: {
    orgId: string;
    orgSubnet: string | null;
    orgIpv6Prefix: string | null;
    siteId: number;
    sourceAddrs: Iterable<string>;
}): Promise<Map<string, ResolvedClient>> {
    const ipToClient = new Map<string, ResolvedClient>();

    const cidrSuffix = orgSubnet?.includes("/")
        ? orgSubnet.substring(orgSubnet.indexOf("/"))
        : null;
    if (!cidrSuffix) {
        return ipToClient;
    }

    // the IPv4 tunnel address each source stands for, and the source IPs
    // (IPv4, or a tunnel IPv6 address) that map to it
    const sourceIpsByIpv4 = new Map<string, Set<string>>();
    for (const addr of sourceAddrs) {
        if (!addr) {
            continue;
        }
        const ip = sourceAddrToIp(addr);
        const ipv4 = tunnelAddressToIpv4(ip, orgIpv6Prefix);
        const sourceIps = sourceIpsByIpv4.get(ipv4) ?? new Set<string>();
        sourceIps.add(ip);
        sourceIpsByIpv4.set(ipv4, sourceIps);
    }
    if (sourceIpsByIpv4.size === 0) {
        return ipToClient;
    }

    const subnetQueries = Array.from(sourceIpsByIpv4.keys()).map(
        (ip) => `${ip}${cidrSuffix}`
    );

    logger.debug(`Subnet queries: ${JSON.stringify(subnetQueries)}`);

    const matchedClients = await db
        .select({
            clientId: clients.clientId,
            userId: clients.userId,
            subnet: clients.subnet,
            clientEndpoint: clientSitesAssociationsCache.endpoint
        })
        .from(clients)
        .leftJoin(
            // this should be one to one
            clientSitesAssociationsCache,
            and(
                eq(clients.clientId, clientSitesAssociationsCache.clientId),
                eq(clientSitesAssociationsCache.siteId, siteId)
            )
        )
        .where(
            and(
                eq(clients.orgId, orgId),
                inArray(clients.subnet, subnetQueries)
            )
        );

    for (const c of matchedClients) {
        const ip = c.subnet.split("/")[0];
        logger.debug(`Client ${c.clientId} subnet ${c.subnet} matches ${ip}`);
        for (const sourceIp of sourceIpsByIpv4.get(ip) ?? []) {
            ipToClient.set(sourceIp, {
                clientId: c.clientId,
                userId: c.userId,
                clientEndpoint: c.clientEndpoint
            });
        }
    }

    return ipToClient;
}

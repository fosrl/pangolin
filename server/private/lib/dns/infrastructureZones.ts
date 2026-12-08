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

type DnsZoneConfig = {
    cname_extension: string;
    site_extension?: string;
    cname_alternate_extensions?: string[];
    zones?: string[];
};

// Zones the DNS server is authoritative for regardless of the customer
// `domains` table: the cname/site extensions, which are always ours to answer
// for, plus any extra zones listed in `dns.zones`.
export function getInfrastructureZones(
    dnsConfig: DnsZoneConfig | undefined
): Set<string> {
    if (!dnsConfig) {
        return new Set();
    }

    const zones = [
        dnsConfig.cname_extension,
        dnsConfig.site_extension,
        ...(dnsConfig.cname_alternate_extensions ?? []),
        ...(dnsConfig.zones ?? [])
    ];

    return new Set(
        zones
            .filter((zone): zone is string => !!zone)
            .map((zone) => zone.toLowerCase().replace(/\.$/, ""))
    );
}

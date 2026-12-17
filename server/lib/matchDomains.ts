// Match domains for client DNS, shared by the server and the dashboard.
//
// Each entry is a wildcard pattern (such as *.corp.internal) and, optionally,
// where the client sends the queries it matches. Without servers the client
// uses its primary and secondary upstream DNS servers; without tunnel, its
// DNS Over Tunnel setting. Queries that match no entry go to the device's
// own DNS servers.
export type MatchDomainRoute = {
    domain: string;
    // IP addresses of the DNS servers for this domain.
    servers?: string[];
    // Whether to query the servers through the tunnel.
    tunnel?: boolean;
};

// How an entry is stored and returned by the role client settings API: an
// entry with no servers or tunnel setting is a bare pattern string, the
// format the API used before entries could name servers, so existing
// integrations keep reading the same values.
export type MatchDomainEntry = string | MatchDomainRoute;

export function toMatchDomainRoute(entry: MatchDomainEntry): MatchDomainRoute {
    if (typeof entry === "string") return { domain: entry };
    const route: MatchDomainRoute = { domain: entry.domain };
    if (entry.servers?.length) route.servers = entry.servers;
    if (entry.tunnel !== undefined) route.tunnel = entry.tunnel;
    return route;
}

export function compactMatchDomain(entry: MatchDomainEntry): MatchDomainEntry {
    const route = toMatchDomainRoute(entry);
    return route.servers || route.tunnel !== undefined ? route : route.domain;
}

export function matchDomainPattern(entry: MatchDomainEntry): string {
    return typeof entry === "string" ? entry : entry.domain;
}

// Reads entries from stored JSON, skipping anything malformed. Returns
// undefined when there are none.
export function parseMatchDomainEntries(
    value: string | null
): MatchDomainEntry[] | undefined {
    if (!value) return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return undefined;
    }
    if (!Array.isArray(parsed)) return undefined;

    const entries: MatchDomainEntry[] = [];
    for (const item of parsed) {
        if (typeof item === "string") {
            if (item) entries.push(item);
            continue;
        }
        if (
            !item ||
            typeof item !== "object" ||
            typeof item.domain !== "string" ||
            !item.domain
        ) {
            continue;
        }
        entries.push(
            compactMatchDomain({
                domain: item.domain,
                servers: Array.isArray(item.servers)
                    ? item.servers.filter(
                          (s: unknown): s is string => typeof s === "string"
                      )
                    : undefined,
                tunnel:
                    typeof item.tunnel === "boolean" ? item.tunnel : undefined
            })
        );
    }
    return entries.length ? entries : undefined;
}

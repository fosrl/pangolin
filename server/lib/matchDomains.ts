// Match and Route Names: the names a client looks up through Pangolin, shared
// by the server and the dashboard. The API and the clients call them match
// domains.
//
// Each entry is a name, which may hold * wildcards (such as *.corp.internal),
// and optionally the DNS servers to ask for it. Names are checked top to
// bottom and the first match is used. A name with no DNS servers uses the
// Primary and Secondary Upstream DNS Servers. Lookups for names that match no
// entry skip Pangolin and go to the device's own DNS servers. With no entries
// at all, Pangolin looks up every name.
export type MatchDomainRoute = {
    // The name, such as *.corp.internal.
    domain: string;
    // IP addresses of the DNS servers to ask for this name.
    servers?: string[];
    // Send Over Tunnel: whether lookups to this name's DNS servers go through
    // the tunnel (true) or over the local network (false). Unset follows the
    // DNS Over Tunnel setting. It only applies when the entry has servers.
    tunnel?: boolean;
};

// How an entry is stored and returned by the role client settings API: an
// entry with no DNS servers or Send Over Tunnel setting is a bare name
// string, the format the API used before entries could name servers, so
// existing integrations keep reading the same values.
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

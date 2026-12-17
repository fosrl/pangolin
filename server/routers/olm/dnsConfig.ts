import config from "@server/lib/config";
import type { MatchDomainEntry } from "@server/lib/matchDomains";

// Mirrors the optional fields on the olm client's TunnelConfig - any field
// present here overrides the value the olm client is otherwise locally
// configured with; an absent field leaves the client's own config alone.
export type OlmDnsConfig = {
    upstreamDns?: string[];
    overrideDns?: boolean;
    tunnelDns?: boolean;
    // Olm accepts pattern strings (all versions) and, from the version with
    // match domain routing, objects naming the entry's servers and tunnel.
    matchDomains?: MatchDomainEntry[];
};

export function buildOlmDnsConfig(): OlmDnsConfig | undefined {
    return {
        upstreamDns: undefined,
        overrideDns: undefined,
        tunnelDns: undefined,
        matchDomains: undefined
    };
}

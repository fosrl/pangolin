import ipaddr from "ipaddr.js";
import type { BatchSendMessage } from "../ws/types";

// Most IPv6 endpoints an olm can ask its sites to punch
const MAX_IPV6_ENDPOINTS = 2;

// One client and site pair, with what each side needs to reach the other.
export type PunchRow = {
    siteId: number;
    siteEndpoint: string | null;
    // JSON list of the endpoints the site reported itself
    siteLocalEndpoints: string | null;
    newtId: string;
    clientId: number;
    clientPubKey: string | null;
    // The endpoint gerbil saw for the client, and the key it was using then
    clientEndpoint: string | null;
    endpointPubKey: string | null;
    olmId: string;
    isRelayed: boolean;
    isJitMode: boolean;
};

/**
 * Whether both sides should be told to hole punch the endpoints gerbil saw.
 * Only relayed pairs need it, and only when both endpoints are known and the
 * client's one belongs to its current session.
 */
export function canPunch(row: PunchRow): boolean {
    return (
        row.isRelayed &&
        !row.isJitMode &&
        !!row.siteEndpoint &&
        !!row.clientEndpoint &&
        !!row.clientPubKey &&
        row.clientPubKey === row.endpointPubKey
    );
}

/**
 * Whether the site should be told to punch the IPv6 endpoints its client
 * reported. IPv6 is preferred to a direct IPv4 connection, so the pair doesn't
 * have to be relayed.
 */
export function canPunchIPv6(row: PunchRow): boolean {
    return (
        !row.isJitMode &&
        !!row.clientPubKey &&
        parseLocalEndpoints(row.siteLocalEndpoints).some(isPublicIPv6Endpoint)
    );
}

export function parseLocalEndpoints(json: string | null): string[] {
    if (!json) {
        return [];
    }
    try {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed)
            ? parsed.filter((endpoint) => typeof endpoint === "string")
            : [];
    } catch {
        return [];
    }
}

/** The usable ones of the endpoints an olm reported for itself. */
export function parseIPv6Endpoints(endpoints: unknown): string[] {
    return Array.isArray(endpoints)
        ? endpoints.filter(isPublicIPv6Endpoint).slice(0, MAX_IPV6_ENDPOINTS)
        : [];
}

function isPublicIPv6Endpoint(endpoint: unknown): endpoint is string {
    if (typeof endpoint !== "string") {
        return false;
    }
    const match = /^\[([0-9a-f:.]+)\]:(\d{1,5})$/i.exec(endpoint);
    if (!match || !ipaddr.IPv6.isValid(match[1])) {
        return false;
    }
    const port = Number(match[2]);
    return (
        port > 0 &&
        port <= 65535 &&
        ipaddr.IPv6.parse(match[1]).range() === "unicast"
    );
}

/**
 * Builds one message per newt and one per olm. They carry no config version:
 * nothing here is configuration, and a lost message only delays the next try.
 *
 * A newt gets an entry for each endpoint to punch. An olm gets an empty endpoint
 * for a site it should only try over IPv6.
 */
export function buildPunchMessages(
    rows: PunchRow[],
    ipv6Endpoints: string[] = []
): BatchSendMessage[] {
    const byNewt = new Map<string, { publicKey: string; endpoint: string }[]>();
    const byOlm = new Map<string, { siteIds: number[]; endpoints: string[] }>();

    for (const row of rows) {
        const punch = canPunch(row);
        const endpoints = [
            ...(punch ? [row.clientEndpoint!] : []),
            ...(canPunchIPv6(row) ? ipv6Endpoints : [])
        ];
        if (endpoints.length === 0) {
            continue;
        }

        const peers = byNewt.get(row.newtId) ?? [];
        for (const endpoint of new Set(endpoints)) {
            peers.push({ publicKey: row.clientPubKey!, endpoint });
        }
        byNewt.set(row.newtId, peers);

        const olm = byOlm.get(row.olmId) ?? { siteIds: [], endpoints: [] };
        olm.siteIds.push(row.siteId);
        olm.endpoints.push(punch ? row.siteEndpoint! : "");
        byOlm.set(row.olmId, olm);
    }

    return [
        ...Array.from(byNewt, ([clientId, peers]) => ({
            clientId,
            message: { type: "newt/wg/peer/punch", data: { peers } }
        })),
        ...Array.from(byOlm, ([clientId, data]) => ({
            clientId,
            message: { type: "olm/wg/peer/punch", data }
        }))
    ];
}

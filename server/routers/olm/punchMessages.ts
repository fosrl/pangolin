import type { BatchSendMessage } from "../ws/types";

// One client and site pair, with what each side needs to reach the other.
export type PunchRow = {
    siteId: number;
    siteEndpoint: string | null;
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
 * Whether both sides should be told to hole punch each other. Only relayed
 * pairs need it, and only when both endpoints are known and the client's one
 * belongs to its current session.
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
 * Builds one message per newt and one per olm. They carry no config version:
 * nothing here is configuration, and a lost message only delays the next try.
 */
export function buildPunchMessages(rows: PunchRow[]): BatchSendMessage[] {
    const byNewt = new Map<string, { publicKey: string; endpoint: string }[]>();
    const byOlm = new Map<string, { siteIds: number[]; endpoints: string[] }>();

    for (const row of rows) {
        const peers = byNewt.get(row.newtId) ?? [];
        peers.push({
            publicKey: row.clientPubKey!,
            endpoint: row.clientEndpoint!
        });
        byNewt.set(row.newtId, peers);

        const olm = byOlm.get(row.olmId) ?? { siteIds: [], endpoints: [] };
        olm.siteIds.push(row.siteId);
        olm.endpoints.push(row.siteEndpoint!);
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

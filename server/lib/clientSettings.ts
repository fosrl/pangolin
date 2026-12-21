import type { MatchDomainRoute } from "@server/lib/matchDomains";

// The client settings an org applies to a client, resolved from the
// roleClientSettings table. User devices fetch these from
// GET /org/:orgId/my-client-settings and machine clients from
// POST /auth/olm/client-settings, each time they connect and when their settings
// are opened. An absent field is not managed by the server: the client
// uses its own value for it.
export type ClientSettings = {
    overrideDns?: boolean;
    mtu?: number;
    tunnelDns?: boolean;
    primaryDns?: string;
    secondaryDns?: string;
    exitNodeTakesPrecedence?: boolean;
    exitNodeSiteResourceId?: number;
    exitNodeLocked?: boolean;
    // The match domain patterns alone, for clients that predate
    // matchDomainRoutes. They send every pattern to the upstream DNS servers.
    matchDomains?: string[];
    // The same entries in full, including each one's DNS servers and tunnel
    // setting. Clients that read this ignore matchDomains.
    matchDomainRoutes?: MatchDomainRoute[];
    preferLocalRoutes?: boolean;
};

// Client settings are an enterprise feature; this is the OSS stub of
// server/private/lib/clientSettings.ts.
export async function getClientSettingsForUser(
    orgId: string,
    userId: string
): Promise<ClientSettings | undefined> {
    return undefined;
}

export async function getClientSettingsForClient(client: {
    clientId: number;
    orgId: string;
    userId: string | null;
}): Promise<ClientSettings | undefined> {
    return undefined;
}

// Version fields stored on newts and olms, shown in the dashboard.
export type StoredAgentVersions = {
    version: string | null;
    agent: string | null;
    agentVersion: string | null;
};

type ReportedAgentVersions = {
    version: unknown;
    agent: unknown;
    agentVersion: unknown;
};

function isReported(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

// Returns only the fields the client reported that differ from what is
// stored, or null when nothing needs writing. Fields the client left out are
// never cleared: some register messages carry only the public key.
function getVersionUpdate(
    stored: StoredAgentVersions,
    reported: ReportedAgentVersions
): Partial<StoredAgentVersions> | null {
    const update: Partial<StoredAgentVersions> = {};

    if (isReported(reported.version) && reported.version !== stored.version) {
        update.version = reported.version;
    }
    if (isReported(reported.agent) && reported.agent !== stored.agent) {
        update.agent = reported.agent;
    }
    if (
        isReported(reported.agentVersion) &&
        reported.agentVersion !== stored.agentVersion
    ) {
        update.agentVersion = reported.agentVersion;
    }

    return Object.keys(update).length > 0 ? update : null;
}

export function getNewtVersionUpdate(
    stored: StoredAgentVersions,
    data: { newtVersion?: unknown; agent?: unknown; agentVersion?: unknown }
): Partial<StoredAgentVersions> | null {
    // Plain newt reports no agentVersion of its own: it is the agent.
    const agentVersion =
        !data.agentVersion && data.agent === "newt"
            ? data.newtVersion
            : data.agentVersion;

    return getVersionUpdate(stored, {
        version: data.newtVersion,
        agent: data.agent,
        agentVersion
    });
}

export function getOlmVersionUpdate(
    stored: StoredAgentVersions,
    data: { olmVersion?: unknown; olmAgent?: unknown; agentVersion?: unknown }
): Partial<StoredAgentVersions> | null {
    // Olm clients that predate agentVersion report the version of the app
    // embedding olm (Pangolin Windows, the CLI, ...) in olmVersion, so it
    // doubles as the agent version. Newer clients report the olm library
    // version in olmVersion and the app version in agentVersion.
    const agentVersion =
        data.agentVersion === undefined ? data.olmVersion : data.agentVersion;

    return getVersionUpdate(stored, {
        version: data.olmVersion,
        agent: data.olmAgent,
        agentVersion
    });
}

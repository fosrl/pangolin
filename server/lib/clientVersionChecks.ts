import semver from "semver";

// NEWT AND OLM
// Pass the newt/olm library version (newts.version / olms.version), not
// agentVersion: the agent may be an app embedding the library (the CLI,
// Pangolin Windows, ...) whose version is unrelated to the protocol support.
export function canCompress(
    clientVersion: string | null | undefined,
    agent: "newt" | "olm"
): boolean {
    try {
        if (!clientVersion) return false;
        // check if it is a valid semver
        if (!semver.valid(clientVersion)) return false;
        if (agent === "newt") {
            return semver.gte(clientVersion, "1.10.3");
        } else if (agent === "olm") {
            return semver.gte(clientVersion, "1.4.3");
        }
        return false;
    } catch {
        return false;
    }
}

// Whether this newt client understands `tlsCertId` references into the
// sync message's `certs` array, instead of requiring each target to carry
// its own inline `tlsCert`/`tlsKey` PEM data. Bump the version floor here to
// match whatever release first ships the newt-side support.
// NEWT
export function supportsCertReferences(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.16.0");
    } catch {
        return false;
    }
}

// Whether this newt client understands newt/wg/client-identities/add, used to
// set Remote-* headers on requests through its HTTP proxy. Bump the version
// floor here to match whatever release first ships the newt-side support.
// NEWT
export function supportsClientIdentities(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.19.0");
    } catch {
        return false;
    }
}

// Whether this newt client understands the v2 subnet proxy target format.
// Older clients need targets converted back to v1 before they are sent.
// NEWT
export function supportsTargetsV2(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.10.3");
    } catch {
        return false;
    }
}

// Whether this newt client maps a range rewriteTo (a cidr alias) host-for-host
// onto the destination range. Older clients rewrite every packet to the
// range's first address, so cidr alias targets are left out for them. Bump
// the version floor here to match whatever release first ships the newt-side
// support.
// NEWT
export function supportsCidrAlias(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.21.0");
    } catch {
        return false;
    }
}

// Whether this newt client understands the sync message sent when its config
// version falls behind the server's.
// NEWT
export function supportsSync(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.14.0");
    } catch {
        return false;
    }
}

// Whether this olm client understands olm/restart, which tears down and
// re-establishes its tunnel. Bump the version floor here to match whatever
// release first ships the olm-side support.
// OLM
export function supportsRestart(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.11.0");
    } catch {
        return false;
    }
}

// Whether this olm client understands the olm/dns/blocklist message (DNS
// blocklists pushed by the server) and sends olm/dns/querylog batches. Bump the
// version floor here to match whatever release first ships the olm-side support.
// OLM
export function supportsDnsBlocklist(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.11.0");
    } catch {
        return false;
    }
}

// Whether this olm client understands the block page fields of
// olm/dns/blocklist (pageCompressed and pageUrl). Older clients get every
// blocked domain in the main list instead. Bump the version floor here to
// match whatever release first ships the olm-side support.
// OLM
export function supportsDnsBlockPage(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.11.0");
    } catch {
        return false;
    }
}

// Whether this olm client understands the allow list field of
// olm/dns/blocklist (allowCompressed), which lets an allowed subdomain through
// even when a parent domain is blocked. Older clients only get the block
// lists with allowed domains taken out. Bump the version floor here to match
// whatever release first ships the olm-side support.
// OLM
export function supportsDnsAllowList(
    clientVersion: string | null | undefined
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        return semver.gte(clientVersion, "1.11.0");
    } catch {
        return false;
    }
}

// Whether this newt/olm client applies a WireGuard preshared key sent with a
// peer (presharedKey). WireGuard drops the handshake when only one end holds
// a key, so a key must never be sent for a tunnel with an older client on
// either end. Bump the version floors here to match whatever releases first
// ship the newt-side and olm-side support.
// NEWT AND OLM
export function supportsPresharedKeys(
    clientVersion: string | null | undefined,
    agent: "newt" | "olm"
): boolean {
    try {
        if (!clientVersion) return false;
        if (!semver.valid(clientVersion)) return false;
        if (agent === "newt") {
            return semver.gte(clientVersion, "1.23.0");
        } else if (agent === "olm") {
            return semver.gte(clientVersion, "1.12.0");
        }
        return false;
    } catch {
        return false;
    }
}

import config from "@server/lib/config";
import logger from "@server/logger";
import { gerbilSharedSecret } from "@server/lib/gerbilAuth";
import { supportsPresharedKeys } from "@server/lib/clientVersionChecks";
import {
    derivePresharedKey,
    exitNodeSupportsPresharedKeys,
    PresharedKeyTunnel
} from "@server/lib/presharedKeyDerivation";

// WireGuard preshared keys add a symmetric secret to the handshake, so tunnel
// traffic recorded today cannot be decrypted later by breaking Curve25519.
//
// WireGuard drops the handshake when only one end of a tunnel holds a key, so
// each helper returns a key only when every party on that tunnel is known to
// apply it, and undefined otherwise. Both ends of a tunnel must be configured
// from the same helper with the same inputs.

type SiteEnd = { siteId: number; version: string | null | undefined };
type ClientEnd = {
    clientId: number;
    pubKey: string | null | undefined;
    // the version of the olm on this client
    version: string | null | undefined;
};
type ExitNodeEnd = {
    exitNodeId: number;
    publicKey: string;
    type: string | null;
    capabilities: string | null;
};

export function presharedKeysEnabled(): boolean {
    return (
        config.getRawConfig().flags?.enable_wireguard_preshared_keys ?? false
    );
}

// Tunnels that end on a Gerbil only get a key when Gerbil authenticates to
// this server: its key travels in the get-config response and in /peer
// calls, and without the shared secret anyone who can reach the internal API
// could ask for it. Tunnels between a client and a site are not affected,
// their keys travel over the agents' authenticated websockets.
let warnedNoGerbilSecret = false;
export function gerbilPresharedKeysAllowed(): boolean {
    if (gerbilSharedSecret()) {
        return true;
    }
    if (presharedKeysEnabled() && !warnedNoGerbilSecret) {
        warnedNoGerbilSecret = true;
        logger.warn(
            "flags.enable_wireguard_preshared_keys is on but gerbil.shared_secret is not set: tunnels to Gerbil (site to exit node, client to exit node) will not use preshared keys. Set the same secret here and on Gerbil (--shared-secret) to enable them."
        );
    }
    return false;
}

function derive(tunnel: PresharedKeyTunnel): string {
    return derivePresharedKey(config.getRawConfig().server.secret!, tunnel);
}

// Site tunnel: Newt <-> Gerbil. pubKey is the key of the site's tunnel to
// the exit node (sites.pubKey), version the version of its newt.
export function sitePresharedKey(
    site: SiteEnd & { pubKey: string | null | undefined },
    exitNode: ExitNodeEnd | null | undefined
): string | undefined {
    if (!presharedKeysEnabled() || !site.pubKey || !exitNode) {
        return undefined;
    }
    if (
        !supportsPresharedKeys(site.version, "newt") ||
        !gerbilPresharedKeysAllowed() ||
        !exitNodeSupportsPresharedKeys(exitNode)
    ) {
        return undefined;
    }
    return derive({
        type: "site-exit",
        siteId: site.siteId,
        sitePubKey: site.pubKey,
        exitNodeId: exitNode.exitNodeId,
        exitNodePublicKey: exitNode.publicKey
    });
}

// Client tunnel: Olm <-> Newt. The site's publicKey is the key of its client
// device (sites.publicKey), version the version of its newt.
export function clientSitePresharedKey(
    client: ClientEnd,
    site: SiteEnd & { publicKey: string | null | undefined }
): string | undefined {
    if (!presharedKeysEnabled() || !client.pubKey || !site.publicKey) {
        return undefined;
    }
    if (
        !supportsPresharedKeys(client.version, "olm") ||
        !supportsPresharedKeys(site.version, "newt")
    ) {
        return undefined;
    }
    return derive({
        type: "client-site",
        clientId: client.clientId,
        clientPubKey: client.pubKey,
        siteId: site.siteId,
        sitePublicKey: site.publicKey
    });
}

// Exit node tunnel: Olm <-> Gerbil.
export function clientExitNodePresharedKey(
    client: ClientEnd,
    exitNode: ExitNodeEnd | null | undefined
): string | undefined {
    if (!presharedKeysEnabled() || !client.pubKey || !exitNode) {
        return undefined;
    }
    if (
        !supportsPresharedKeys(client.version, "olm") ||
        !gerbilPresharedKeysAllowed() ||
        !exitNodeSupportsPresharedKeys(exitNode)
    ) {
        return undefined;
    }
    return derive({
        type: "client-exit",
        clientId: client.clientId,
        clientPubKey: client.pubKey,
        exitNodeId: exitNode.exitNodeId,
        exitNodePublicKey: exitNode.publicKey
    });
}

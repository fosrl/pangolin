import { hkdfSync } from "crypto";

// Bump the version to rotate every derived key at once.
const PRESHARED_KEY_INFO_VERSION = "pangolin-wg-psk-v1";

// The capability a Gerbil reports in its get-config request when it applies
// the presharedKey of a peer.
export const GERBIL_CAPABILITY_PRESHARED_KEY = "wgPresharedKey";

// The three kinds of tunnel that can carry a preshared key, each naming the
// database identity and the WireGuard public key of both of its ends.
export type PresharedKeyTunnel =
    | {
          // Newt <-> Gerbil. sitePubKey is sites.pubKey.
          type: "site-exit";
          siteId: number;
          sitePubKey: string;
          exitNodeId: number;
          exitNodePublicKey: string;
      }
    | {
          // Olm <-> Gerbil.
          type: "client-exit";
          clientId: number;
          clientPubKey: string;
          exitNodeId: number;
          exitNodePublicKey: string;
      }
    | {
          // Olm <-> Newt. sitePublicKey is the key of the site's client
          // device (sites.publicKey), not of its tunnel to the exit node.
          type: "client-site";
          clientId: number;
          clientPubKey: string;
          siteId: number;
          sitePublicKey: string;
      };

function tunnelFields(tunnel: PresharedKeyTunnel): string[] {
    switch (tunnel.type) {
        case "site-exit":
            return [
                String(tunnel.siteId),
                String(tunnel.exitNodeId),
                tunnel.sitePubKey,
                tunnel.exitNodePublicKey
            ];
        case "client-exit":
            return [
                String(tunnel.clientId),
                String(tunnel.exitNodeId),
                tunnel.clientPubKey,
                tunnel.exitNodePublicKey
            ];
        case "client-site":
            return [
                String(tunnel.clientId),
                String(tunnel.siteId),
                tunnel.clientPubKey,
                tunnel.sitePublicKey
            ];
    }
}

// Each field is prefixed with its length, so no two different lists of fields
// can encode to the same bytes.
function encodeFields(fields: string[]): Buffer {
    return Buffer.concat(
        fields.flatMap((field) => {
            const bytes = Buffer.from(field, "utf8");
            const length = Buffer.alloc(4);
            length.writeUInt32BE(bytes.length);
            return [length, bytes];
        })
    );
}

// Derive the WireGuard preshared key for a tunnel. Returns a base64 32-byte
// key, the format WireGuard keys are exchanged in.
//
// The key is derived instead of stored, so every code path that configures
// one end of a tunnel computes the same value without a database column, and
// the key rotates whenever either end generates a new key pair (Newt and Olm
// do on every start).
//
// The public keys are whatever the agents registered with, so they are not
// enough on their own: an agent could register with somebody else's public
// key. The key is therefore also bound to the kind of tunnel and to the
// server-side identity of both ends. A site, client or exit node only ever
// gets keys derived for its own ID, which differ from every other party's
// keys even for the same pair of public keys.
export function derivePresharedKey(
    secret: string,
    tunnel: PresharedKeyTunnel
): string {
    const derived = hkdfSync(
        "sha256",
        secret,
        Buffer.alloc(0),
        encodeFields([
            PRESHARED_KEY_INFO_VERSION,
            tunnel.type,
            ...tunnelFields(tunnel)
        ]),
        32
    );
    return Buffer.from(derived).toString("base64");
}

// Whether an exit node applies preshared keys. Only Gerbil reports
// capabilities; a remote exit node never gets a key.
export function exitNodeSupportsPresharedKeys(exitNode: {
    type: string | null;
    capabilities: string | null;
}): boolean {
    if (exitNode.type !== "gerbil" || !exitNode.capabilities) {
        return false;
    }
    try {
        const capabilities = JSON.parse(exitNode.capabilities);
        return (
            Array.isArray(capabilities) &&
            capabilities.includes(GERBIL_CAPABILITY_PRESHARED_KEY)
        );
    } catch {
        return false;
    }
}

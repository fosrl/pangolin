import { test } from "node:test";
import assert from "node:assert/strict";
import { generateSiteClientWireGuardConfig } from "./wireguard";

const sitePrivateKey = "sitePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCC=";
const sitePublicKey = "sitePublicKeyAAAAAAAAAAAAAAAAAAAAAAAAAA=";

test("site client peers with the pick-site-defaults exit node", () => {
    const exitNodePublicKey = "exitNodePublicKeyBBBBBBBBBBBBBBBBBBBB=";
    const defaults = {
        exitNodeId: 1,
        address: "100.89.128.1/32",
        publicKey: exitNodePublicKey,
        name: "gerbil",
        listenPort: 51820,
        endpoint: "vpn.example.com",
        subnet: "100.89.128.12/30",
        newtId: "newt",
        newtSecret: "secret"
    };

    // Credential regeneration used to pass the site public key as the peer.
    // The helper reads defaults.publicKey from pick-site-defaults instead.
    const config = generateSiteClientWireGuardConfig(sitePrivateKey, defaults);

    assert.match(
        config,
        /^PrivateKey = sitePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCC=$/m
    );
    assert.match(
        config,
        /^PublicKey = exitNodePublicKeyBBBBBBBBBBBBBBBBBBBB=$/m
    );
    assert.equal(config.includes(`PublicKey = ${sitePublicKey}`), false);

    const otherExitNode = "otherExitNodePublicKeyDDDDDDDDDDDDDD=";
    const other = generateSiteClientWireGuardConfig(sitePrivateKey, {
        ...defaults,
        publicKey: otherExitNode
    });
    assert.match(other, /^PublicKey = otherExitNodePublicKeyDDDDDDDDDDDDDD=$/m);
    assert.equal(other.includes(exitNodePublicKey), false);
});

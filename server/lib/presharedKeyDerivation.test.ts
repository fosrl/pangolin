import {
    derivePresharedKey,
    exitNodeSupportsPresharedKeys
} from "./presharedKeyDerivation";
import { supportsPresharedKeys } from "./clientVersionChecks";
import { test } from "node:test";
import assert from "node:assert/strict";

const keyA = "mISEcBOvkvTXZ4tnfcoxxEsEkRZCcjPd5pjqdwX1kRA=";
const keyB = "VdiJloMngKQ3u+MsVJ/TUvCPEFtrNERnNs/YmA7PXFw=";
const keyC = "GPxj/wuw6p8ohwCSn/akBDl64SWjZkwlg8rx8YWcN0g=";

const siteExit = {
    type: "site-exit",
    siteId: 1,
    sitePubKey: keyA,
    exitNodeId: 2,
    exitNodePublicKey: keyB
} as const;
const clientExit = {
    type: "client-exit",
    clientId: 1,
    clientPubKey: keyA,
    exitNodeId: 2,
    exitNodePublicKey: keyB
} as const;
const clientSite = {
    type: "client-site",
    clientId: 1,
    clientPubKey: keyA,
    siteId: 2,
    sitePublicKey: keyB
} as const;

test("derivePresharedKey returns a base64 32-byte key", () => {
    const psk = derivePresharedKey("secret", siteExit);
    assert.equal(Buffer.from(psk, "base64").length, 32);
    assert.equal(Buffer.from(psk, "base64").toString("base64"), psk);
});

test("derivePresharedKey is stable for the same tunnel", () => {
    assert.equal(
        derivePresharedKey("secret", siteExit),
        derivePresharedKey("secret", { ...siteExit })
    );
});

test("derivePresharedKey changes with either public key and the secret", () => {
    const psk = derivePresharedKey("secret", siteExit);
    assert.notEqual(
        psk,
        derivePresharedKey("secret", { ...siteExit, sitePubKey: keyC })
    );
    assert.notEqual(
        psk,
        derivePresharedKey("secret", { ...siteExit, exitNodePublicKey: keyC })
    );
    assert.notEqual(psk, derivePresharedKey("other secret", siteExit));
});

test("derivePresharedKey differs across tunnel classes for the same IDs and key pair", () => {
    const keys = new Set([
        derivePresharedKey("secret", siteExit),
        derivePresharedKey("secret", clientExit),
        derivePresharedKey("secret", clientSite)
    ]);
    assert.equal(keys.size, 3);
});

test("derivePresharedKey differs across identities for the same key pair", () => {
    // A second site or client registering with the same public keys never
    // gets the first one's key.
    assert.notEqual(
        derivePresharedKey("secret", siteExit),
        derivePresharedKey("secret", { ...siteExit, siteId: 3 })
    );
    assert.notEqual(
        derivePresharedKey("secret", siteExit),
        derivePresharedKey("secret", { ...siteExit, exitNodeId: 3 })
    );
    assert.notEqual(
        derivePresharedKey("secret", clientExit),
        derivePresharedKey("secret", { ...clientExit, clientId: 3 })
    );
    assert.notEqual(
        derivePresharedKey("secret", clientSite),
        derivePresharedKey("secret", { ...clientSite, clientId: 3 })
    );
    assert.notEqual(
        derivePresharedKey("secret", clientSite),
        derivePresharedKey("secret", { ...clientSite, siteId: 3 })
    );
});

test("derivePresharedKey does not confuse fields that concatenate alike", () => {
    // IDs 1 and 23 against IDs 12 and 3, and swapped roles
    assert.notEqual(
        derivePresharedKey("secret", {
            ...clientSite,
            clientId: 1,
            siteId: 23
        }),
        derivePresharedKey("secret", { ...clientSite, clientId: 12, siteId: 3 })
    );
    assert.notEqual(
        derivePresharedKey("secret", clientSite),
        derivePresharedKey("secret", {
            ...clientSite,
            clientPubKey: keyB,
            sitePublicKey: keyA
        })
    );
});

test("exitNodeSupportsPresharedKeys needs a gerbil that reported the capability", () => {
    const capabilities = JSON.stringify(["wgPresharedKey"]);
    assert.equal(
        exitNodeSupportsPresharedKeys({ type: "gerbil", capabilities }),
        true
    );
    assert.equal(
        exitNodeSupportsPresharedKeys({ type: "remoteExitNode", capabilities }),
        false
    );
    assert.equal(
        exitNodeSupportsPresharedKeys({ type: "gerbil", capabilities: null }),
        false
    );
    assert.equal(
        exitNodeSupportsPresharedKeys({ type: "gerbil", capabilities: "[]" }),
        false
    );
    assert.equal(
        exitNodeSupportsPresharedKeys({
            type: "gerbil",
            capabilities: "not json"
        }),
        false
    );
});

test("supportsPresharedKeys rejects missing, invalid and older versions", () => {
    assert.equal(supportsPresharedKeys(null, "newt"), false);
    assert.equal(supportsPresharedKeys("version_replaceme", "newt"), false);
    assert.equal(supportsPresharedKeys("1.22.2", "newt"), false);
    assert.equal(supportsPresharedKeys("1.23.0", "newt"), true);
    assert.equal(supportsPresharedKeys("1.11.2", "olm"), false);
    assert.equal(supportsPresharedKeys("1.12.0", "olm"), true);
});

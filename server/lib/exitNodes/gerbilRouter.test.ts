import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import https from "node:https";
import type { AddressInfo } from "node:net";
import {
    chooseGerbilRoute,
    deriveGerbilRouterAuth,
    ed25519SpkiFromSeed,
    gerbilRouterFetch
} from "./gerbilRouter";

const SECRET = "test-secret";
const EXIT_NODE_ID = 42;

// Made by gerbil's routerTLSConfig from the seed derived for SECRET and
// EXIT_NODE_ID, so this also checks that both sides derive the same key.
const GERBIL_CERT = `-----BEGIN CERTIFICATE-----
MIIBNzCB6qADAgECAgEBMAUGAytlcDAgMR4wHAYDVQQDExVyb3V0ZXIuZ2VyYmls
LmludmFsaWQwHhcNMjYxMjE1MTQyNDUzWhcNMzYxMjE1MTUyNDUzWjAgMR4wHAYD
VQQDExVyb3V0ZXIuZ2VyYmlsLmludmFsaWQwKjAFBgMrZXADIQAiMaNS1XoScy/+
QmrpFyJcZhknSI20lwIO1pO7fY22mKNJMEcwDgYDVR0PAQH/BAQDAgeAMBMGA1Ud
JQQMMAoGCCsGAQUFBwMBMCAGA1UdEQQZMBeCFXJvdXRlci5nZXJiaWwuaW52YWxp
ZDAFBgMrZXADQQBqrBnfqwUKUBDNflX5dSHplW/POIMUBcKOGNsFfiAdQ6sRXQcY
eWvAXDt/XEwjxF7HXiBeqUokp5pq5xZrPBAJ
-----END CERTIFICATE-----
`;
const GERBIL_KEY = `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIHQkRIqebF5M6dcck0IKcFvRaTfQTj3O+SDVh0Uxr0ca
-----END PRIVATE KEY-----
`;

describe("deriveGerbilRouterAuth", () => {
    it("is stable for a node and differs between nodes and secrets", () => {
        const a = deriveGerbilRouterAuth(SECRET, 1);
        assert.deepEqual(deriveGerbilRouterAuth(SECRET, 1), a);
        const b = deriveGerbilRouterAuth(SECRET, 2);
        const c = deriveGerbilRouterAuth("other-secret", 1);
        for (const other of [b, c]) {
            assert.notEqual(other.token, a.token);
            assert.notDeepEqual(other.tlsSeed, a.tlsSeed);
        }
        assert.equal(a.tlsSeed.length, 32);
    });

    it("gives the key gerbil serves", () => {
        const { tlsSeed } = deriveGerbilRouterAuth(SECRET, EXIT_NODE_ID);
        const served = new crypto.X509Certificate(GERBIL_CERT).publicKey.export(
            { format: "der", type: "spki" }
        );
        assert.deepEqual(ed25519SpkiFromSeed(tlsSeed), served);
    });
});

describe("gerbilRouterFetch", () => {
    let server: https.Server;
    let port: number;
    const received: {
        path: string;
        authorization?: string;
        token?: string;
        sni?: string;
        body: string;
    }[] = [];

    before(async () => {
        server = https.createServer(
            { cert: GERBIL_CERT, key: GERBIL_KEY },
            (req, res) => {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    received.push({
                        path: req.url ?? "",
                        authorization: req.headers.authorization,
                        token: req.headers["p-router-auth"] as string,
                        sni: (req.socket as any).servername,
                        body
                    });
                    if (req.url === "/router/hang") {
                        return;
                    }
                    res.writeHead(201, {
                        "content-type": "text/event-stream",
                        "x-upstream": "yes"
                    });
                    res.write("data: one\n\n");
                    setTimeout(() => res.end("data: two\n\n"), 20);
                });
            }
        );
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve)
        );
        port = (server.address() as AddressInfo).port;
    });

    after(() => {
        server.closeAllConnections();
        server.close();
    });

    const send = (exitNodeId: number, path: string, signal?: AbortSignal) =>
        gerbilRouterFetch(
            SECRET,
            { exitNodeId, endpoint: "127.0.0.1", port },
            path,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    // The provider's key, set by applyAiProviderAuthHeaders.
                    Authorization: "Bearer provider-key"
                },
                body: '{"model":"m"}',
                signal
            }
        );

    it("sends the token and SNI, keeps Authorization, and streams the response back", async () => {
        received.length = 0;
        const res = await send(EXIT_NODE_ID, "/router/v1/chat/completions");
        assert.equal(res.status, 201);
        assert.equal(res.headers.get("x-upstream"), "yes");
        assert.equal(await res.text(), "data: one\n\ndata: two\n\n");

        assert.equal(received.length, 1);
        const { token } = deriveGerbilRouterAuth(SECRET, EXIT_NODE_ID);
        assert.deepEqual(received[0], {
            path: "/router/v1/chat/completions",
            authorization: "Bearer provider-key",
            token,
            sni: "router.gerbil.invalid",
            body: '{"model":"m"}'
        });
    });

    it("sends nothing to a server with another node's key", async () => {
        received.length = 0;
        await assert.rejects(
            send(EXIT_NODE_ID + 1, "/router/v1/chat/completions"),
            /unexpected TLS key/
        );
        assert.equal(received.length, 0);
    });

    it("stops when aborted", async () => {
        const controller = new AbortController();
        const pending = send(EXIT_NODE_ID, "/router/hang", controller.signal);
        setTimeout(() => controller.abort(), 50);
        await assert.rejects(pending, { name: "AbortError" });
    });
});

describe("chooseGerbilRoute", () => {
    const oldPop = {
        exitNodeId: 1,
        endpoint: "venus.pop.pangolin.net",
        reachableAt: "http://10.0.1.5:3003"
    };
    const newPop = {
        exitNodeId: 2,
        endpoint: "titan.pop.pangolin.net",
        reachableAt: "redis://titan"
    };
    const viaReachableAt = {
        kind: "reachableAt",
        baseUrl: "http://10.0.1.5:3003"
    };
    const oldViaEndpoint = {
        kind: "endpoint",
        exitNodeId: 1,
        endpoint: "venus.pop.pangolin.net"
    };
    const newViaEndpoint = {
        kind: "endpoint",
        exitNodeId: 2,
        endpoint: "titan.pop.pangolin.net"
    };

    it("never: private http address only", () => {
        assert.deepEqual(chooseGerbilRoute(oldPop, "never"), viaReachableAt);
        assert.equal(chooseGerbilRoute(newPop, "never"), null);
    });

    it("redis: private http address where there is one, else the endpoint", () => {
        assert.deepEqual(chooseGerbilRoute(oldPop, "redis"), viaReachableAt);
        assert.deepEqual(chooseGerbilRoute(newPop, "redis"), newViaEndpoint);
        assert.deepEqual(
            chooseGerbilRoute({ ...newPop, reachableAt: null }, "redis"),
            newViaEndpoint
        );
    });

    it("always: the endpoint, even for nodes with a private address", () => {
        assert.deepEqual(chooseGerbilRoute(oldPop, "always"), oldViaEndpoint);
        assert.deepEqual(chooseGerbilRoute(newPop, "always"), newViaEndpoint);
    });

    it("skips a node with no usable address", () => {
        for (const mode of ["redis", "always"] as const) {
            assert.equal(
                chooseGerbilRoute({ ...newPop, endpoint: "" }, mode),
                null
            );
        }
    });
});

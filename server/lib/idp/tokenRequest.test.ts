import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as arctic from "arctic";
import {
    exchangeAuthorizationCodeGuarded,
    postToTokenEndpoint
} from "./tokenRequest";
import type { OutboundPolicy } from "@server/lib/outboundAddress";

let server: Server;
let url: string;
let hits = 0;

before(async () => {
    server = createServer((_req, res) => {
        hits++;
        res.end("{}");
    });
    await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve)
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
});

after(() => {
    server.close();
});

// allowPrivate doesn't cover loopback, so the local server stays blocked
const policy: OutboundPolicy = { allowPrivate: true, reservedHostnames: [] };

const body = new URLSearchParams({ grant_type: "refresh_token" });

test("an unguarded request reaches a local IdP", async () => {
    const response = await postToTokenEndpoint(url, {}, body, null);
    assert.equal(response.status, 200);
    assert.equal(hits, 1);
});

test("a guarded request never reaches an internal address", async () => {
    const before = hits;
    await assert.rejects(postToTokenEndpoint(url, {}, body, policy), /allowed/);
    await assert.rejects(
        exchangeAuthorizationCodeGuarded({
            tokenUrl: url,
            clientId: "id",
            clientSecret: "secret",
            redirectUri: "https://example.com/callback",
            code: "code",
            codeVerifier: "verifier",
            policy
        }),
        arctic.ArcticFetchError
    );
    assert.equal(hits, before);
});

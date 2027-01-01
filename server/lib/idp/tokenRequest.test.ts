import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http, { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import type { AddressInfo } from "node:net";
import * as arctic from "arctic";
import {
    exchangeAuthorizationCodeGuarded,
    postToTokenEndpoint
} from "./tokenRequest";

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

const body = new URLSearchParams({ grant_type: "refresh_token" });

test("an unguarded request reaches a local IdP", async () => {
    const response = await postToTokenEndpoint(url, {}, body, false);
    assert.equal(response.status, 200);
    assert.equal(hits, 1);
});

test("a guarded request never reaches an internal address", async () => {
    const before = hits;
    await assert.rejects(postToTokenEndpoint(url, {}, body, true), /allowed/);
    await assert.rejects(
        exchangeAuthorizationCodeGuarded({
            tokenUrl: url,
            clientId: "id",
            clientSecret: "secret",
            redirectUri: "https://example.com/callback",
            code: "code",
            codeVerifier: "verifier"
        }),
        arctic.ArcticFetchError
    );
    assert.equal(hits, before);
});

test("scope and req_cnf reach the token request body", async (t) => {
    let sent = "";
    // a guarded request cannot reach a local server, so stand in for the socket
    t.mock.method(
        http,
        "request",
        (
            _url: unknown,
            _options: unknown,
            onResponse: (res: unknown) => void
        ) => {
            const req = new EventEmitter() as EventEmitter & {
                write: (chunk: string) => void;
                end: () => void;
            };
            req.write = (chunk) => {
                sent += chunk;
            };
            req.end = () =>
                onResponse(
                    Object.assign(Readable.from([Buffer.from("{}")]), {
                        statusCode: 200,
                        headers: {}
                    })
                );
            return req;
        }
    );

    await exchangeAuthorizationCodeGuarded({
        tokenUrl: "http://idp.example.com/token",
        clientId: "id",
        clientSecret: "secret",
        redirectUri: "https://example.com/callback",
        code: "code",
        codeVerifier: "verifier",
        scope: "rdp-scope",
        reqCnf: "key-binding"
    });

    const body = new URLSearchParams(sent);
    assert.equal(body.get("scope"), "rdp-scope");
    assert.equal(body.get("req_cnf"), "key-binding");
});

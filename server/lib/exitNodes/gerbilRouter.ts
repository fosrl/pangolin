import crypto from "node:crypto";
import https from "node:https";
import tls from "node:tls";
import type { Duplex } from "node:stream";
import { Readable } from "node:stream";
import { getRedisRelayName } from "./relayAddress";

// The AI gateway reaches a gerbil's /router/* proxy on another node through
// that node's public SNI port: it connects to <endpoint>:443 with this server
// name, and gerbil hands the connection to its router TLS server instead of
// routing it. Must match gerbil's routerSNI. .invalid never resolves and
// can't be registered (RFC 2606), so no resource hostname collides with it.
export const GERBIL_ROUTER_SNI = "router.gerbil.invalid";

// The same for sites and clients that relay over TCP because their network
// blocks UDP (docs/tcp-relay.md). Must match gerbil's relaySNI and newt's
// tcprelay package.
export const GERBIL_RELAY_SNI = "relay.gerbil.invalid";

/**
 * Whether gerbil serves this server name itself. When gerbil asks where to
 * route one, it is too old to serve it. It must not be told to route it
 * locally then: Traefik could send it straight back to gerbil.
 */
export function isGerbilSni(hostname: string): boolean {
    return hostname === GERBIL_ROUTER_SNI || hostname === GERBIL_RELAY_SNI;
}

// Carries the router token. Authorization is left alone: it belongs to the
// destination (an AI provider's API key, or the caller's own credentials).
// Must match gerbil's routerAuthHeader.
export const GERBIL_ROUTER_AUTH_HEADER = "p-router-auth";

const GERBIL_ROUTER_PORT = 443;
const CONNECT_TIMEOUT_MS = 10_000;

// Sent to gerbil in its get-config response.
export type GerbilRouterAuth = {
    // Token gerbil requires in GERBIL_ROUTER_AUTH_HEADER on /router/* over
    // TLS.
    token: string;
    // Ed25519 seed of gerbil's router TLS key, base64.
    tlsSeed: string;
};

/**
 * Derives the router credentials of one exit node from the server secret.
 * Every Pangolin shares the secret, so any of them can authenticate to any
 * gerbil and knows which TLS key that gerbil must present, without storing
 * or distributing anything. Each node gets its own, so a node's credentials
 * don't open any other node.
 */
export function deriveGerbilRouterAuth(
    secret: string,
    exitNodeId: number
): { token: string; tlsSeed: Buffer } {
    const nodeKey = crypto
        .createHmac("sha256", secret)
        .update(`gerbil-router-v1:${exitNodeId}`)
        .digest();
    const sub = (label: string) =>
        crypto.createHmac("sha256", nodeKey).update(label).digest();
    return {
        token: sub("auth").toString("base64url"),
        tlsSeed: sub("tls")
    };
}

export function gerbilRouterAuthForGerbil(
    secret: string,
    exitNodeId: number
): GerbilRouterAuth {
    const { token, tlsSeed } = deriveGerbilRouterAuth(secret, exitNodeId);
    return { token, tlsSeed: tlsSeed.toString("base64") };
}

// PKCS#8 wrapping of a raw Ed25519 seed (RFC 8410).
const ED25519_PKCS8_PREFIX = Buffer.from(
    "302e020100300506032b657004220420",
    "hex"
);

/** DER SPKI of the Ed25519 public key for a seed. */
export function ed25519SpkiFromSeed(seed: Buffer): Buffer {
    const privateKey = crypto.createPrivateKey({
        key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
        format: "der",
        type: "pkcs8"
    });
    return crypto
        .createPublicKey(privateKey)
        .export({ format: "der", type: "spki" });
}

/**
 * An agent whose TLS connections are only handed to a request once the
 * server has shown the expected public key. The certificate is self-signed,
 * so the chain isn't checked; the key is what identifies the gerbil.
 */
class PinnedGerbilAgent extends https.Agent {
    constructor(private readonly spki: Buffer) {
        super({ keepAlive: true });
    }

    createConnection(
        options: any,
        callback?: (err: Error | null, stream: Duplex) => void
    ): Duplex | null | undefined {
        const socket = tls.connect({
            ...options,
            servername: GERBIL_ROUTER_SNI,
            rejectUnauthorized: false,
            minVersion: "TLSv1.3",
            ALPNProtocols: ["http/1.1"]
        });

        let settled = false;
        const settle = (err: Error | null) => {
            if (settled) return;
            settled = true;
            socket.setTimeout(0);
            socket.off("error", settle);
            if (err) {
                socket.destroy();
            }
            callback?.(err, socket);
        };

        socket.setTimeout(CONNECT_TIMEOUT_MS, () =>
            settle(new Error("gerbil router TLS handshake timed out"))
        );
        socket.once("error", settle);
        socket.once("secureConnect", () => {
            const presented = socket
                .getPeerX509Certificate()
                ?.publicKey.export({ format: "der", type: "spki" });
            if (
                !presented ||
                presented.length !== this.spki.length ||
                !crypto.timingSafeEqual(presented, this.spki)
            ) {
                settle(
                    new Error("gerbil router presented an unexpected TLS key")
                );
                return;
            }
            settle(null);
        });

        return undefined;
    }
}

const agents = new Map<string, PinnedGerbilAgent>();

function agentFor(secret: string, exitNodeId: number): PinnedGerbilAgent {
    const key = `${exitNodeId}`;
    let agent = agents.get(key);
    if (!agent) {
        const { tlsSeed } = deriveGerbilRouterAuth(secret, exitNodeId);
        agent = new PinnedGerbilAgent(ed25519SpkiFromSeed(tlsSeed));
        agents.set(key, agent);
    }
    return agent;
}

export type GerbilRouterTarget = {
    exitNodeId: number;
    // exitNodes.endpoint: the node's public hostname or IP.
    endpoint: string;
    // Overrides the port, for tests.
    port?: number;
};

/**
 * Sends a request to a gerbil's /router/* proxy over its public endpoint and
 * returns the response as a fetch Response, so callers can treat it like one
 * from fetch. `path` includes the /router prefix.
 */
export function gerbilRouterFetch(
    secret: string,
    target: GerbilRouterTarget,
    path: string,
    init: {
        method: string;
        headers: Record<string, string>;
        body: string;
        signal?: AbortSignal;
    }
): Promise<Response> {
    const { token } = deriveGerbilRouterAuth(secret, target.exitNodeId);

    return new Promise<Response>((resolve, reject) => {
        const req = https.request({
            host: target.endpoint,
            port: target.port ?? GERBIL_ROUTER_PORT,
            path,
            method: init.method,
            agent: agentFor(secret, target.exitNodeId),
            signal: init.signal,
            headers: {
                ...init.headers,
                [GERBIL_ROUTER_AUTH_HEADER]: token,
                "content-length": Buffer.byteLength(init.body)
            }
        });

        req.once("response", (res) => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status > 599) {
                res.destroy();
                reject(new Error(`gerbil router returned status ${status}`));
                return;
            }

            const headers = new Headers();
            for (let i = 0; i < res.rawHeaders.length; i += 2) {
                headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
            }

            const noBody =
                init.method === "HEAD" ||
                status === 204 ||
                status === 205 ||
                status === 304;
            if (noBody) {
                res.resume();
            }

            resolve(
                new Response(
                    noBody
                        ? null
                        : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
                    { status, statusText: res.statusMessage, headers }
                )
            );
        });
        req.once("error", reject);
        req.end(init.body);
    });
}

// How the AI gateway reaches a gerbil's /router/* proxy.
export type GerbilRoute =
    | { kind: "reachableAt"; baseUrl: string }
    | ({ kind: "endpoint" } & GerbilRouterTarget);

export type GerbilRouteMode = "never" | "redis" | "always";

/**
 * Picks how to reach an exit node's gerbil, from the node's addresses and
 * this Pangolin's gerbil.ai_router_via_endpoint:
 * - "never": its http(s) reachableAt only; "redis://<name>" nodes can't be
 *   reached (null).
 * - "redis": its http(s) reachableAt if it has one (we share its private
 *   network), otherwise over TLS on its public endpoint.
 * - "always": over TLS on its public endpoint (we share no private network,
 *   so no reachableAt is usable).
 */
export function chooseGerbilRoute(
    node: {
        exitNodeId: number;
        endpoint: string | null;
        reachableAt: string | null;
    },
    mode: GerbilRouteMode
): GerbilRoute | null {
    const reachableAt = node.reachableAt?.trim();
    const hasHttpAddress = !!reachableAt && !getRedisRelayName(reachableAt);
    if (mode !== "always" && hasHttpAddress) {
        return { kind: "reachableAt", baseUrl: reachableAt! };
    }
    const endpoint = node.endpoint?.trim();
    if (mode !== "never" && endpoint) {
        return { kind: "endpoint", exitNodeId: node.exitNodeId, endpoint };
    }
    return null;
}

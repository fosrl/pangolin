import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { sites, exitNodes, ExitNode, clients, newts, olms } from "@server/db";
import { db } from "@server/db";
import { eq, isNotNull, and, ne, inArray } from "drizzle-orm";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import config from "@server/lib/config";
import { fromError } from "zod-validation-error";
import { getAllowedIps } from "../target/helpers";
import { createExitNode } from "#dynamic/routers/gerbil/createExitNode";
import { markExitNodeCheckedIn } from "@server/lib/exitNodes";
import { resolveRelayPort } from "@server/lib/relayPort";
import {
    clientExitNodePresharedKey,
    presharedKeysEnabled,
    sitePresharedKey
} from "@server/lib/presharedKeys";
import { exitNodeSupportsPresharedKeys } from "@server/lib/presharedKeyDerivation";
import {
    checkGerbilSecret,
    GERBIL_SECRET_HEADER,
    gerbilSharedSecret
} from "@server/lib/gerbilAuth";
import { sendOlmSyncMessage } from "../olm/sync";

// Define Zod schema for request validation
const getConfigSchema = z.object({
    publicKey: z.string(),
    reachableAt: z.string().optional(),
    // Set by gerbil's periodic refresh: return only trustedUpstreams and
    // skip building the peer list, which scans every site and client on
    // the exit node.
    trustedUpstreamsOnly: z.boolean().optional(),
    // Optional features this gerbil supports, e.g. "wgPresharedKey". Older
    // gerbils send none.
    capabilities: z.array(z.string()).optional()
});

export type GetConfigResponse = {
    listenPort: number;
    relayPort: number;
    ipAddress: string;
    peers: {
        publicKey: string | null;
        allowedIps: string[];
        presharedKey?: string;
    }[];
    // Endpoints of the other gerbil exit nodes. Gerbil accepts PROXY protocol
    // headers from these when they forward SNI connections to it.
    trustedUpstreams: string[];
};

export type GetTrustedUpstreamsResponse = {
    trustedUpstreams: string[];
};

export async function getConfig(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        // The public key below is only claimed by the caller. Preshared keys
        // and the capabilities that decide who gets them are reserved for a
        // Gerbil that presents the shared secret.
        const auth = checkGerbilSecret(
            gerbilSharedSecret(),
            req.headers[GERBIL_SECRET_HEADER]
        );
        if (auth === "rejected") {
            logger.warn(
                "Rejected a Gerbil get-config request: wrong shared secret, or a secret was sent and gerbil.shared_secret is not set"
            );
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "Invalid Gerbil secret")
            );
        }
        const authenticated = auth === "authenticated";

        // Validate request parameters
        const parsedParams = getConfigSchema.safeParse(req.body);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { publicKey, reachableAt, trustedUpstreamsOnly, capabilities } =
            parsedParams.data;

        if (!publicKey) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "publicKey is required")
            );
        }

        // clean up the public key - keep only valid base64 characters (A-Z, a-z, 0-9, +, /, =)
        const cleanedPublicKey = publicKey.replace(/[^A-Za-z0-9+/=]/g, "");

        if (trustedUpstreamsOnly) {
            const [existingNode] = await db
                .select({ exitNodeId: exitNodes.exitNodeId })
                .from(exitNodes)
                .where(eq(exitNodes.publicKey, cleanedPublicKey))
                .limit(1);

            // An unknown key falls through to the full path below, which
            // registers the exit node.
            if (existingNode) {
                markExitNodeCheckedIn(existingNode.exitNodeId);
                const response: GetTrustedUpstreamsResponse = {
                    trustedUpstreams: await getTrustedUpstreams(
                        existingNode.exitNodeId
                    )
                };
                return res.status(HttpCode.OK).send(response);
            }
        }

        const exitNode = await createExitNode(cleanedPublicKey, reachableAt);

        if (!exitNode) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Failed to create exit node"
                )
            );
        }

        markExitNodeCheckedIn(exitNode.exitNodeId);

        // Remember what this gerbil supports. It reports its capabilities on
        // every start, so an upgrade or a downgrade is picked up here, before
        // the peer list below is built from them. Only an authenticated
        // gerbil can change them: otherwise anyone who can reach this
        // endpoint could strip the keys from an exit node's tunnels or have
        // keys derived for it.
        const reportedCapabilities = capabilities?.length
            ? JSON.stringify([...capabilities].sort())
            : null;
        if (!authenticated) {
            if (
                presharedKeysEnabled() &&
                exitNodeSupportsPresharedKeys(exitNode)
            ) {
                logger.warn(
                    `Exit node ${exitNode.exitNodeId} fetched its config without the Gerbil shared secret but is recorded as using preshared keys: it gets none and its tunnels will fail until it presents the secret again`
                );
            }
        } else if (exitNode.capabilities !== reportedCapabilities) {
            const supportedPresharedKeys =
                exitNodeSupportsPresharedKeys(exitNode);
            await db
                .update(exitNodes)
                .set({ capabilities: reportedCapabilities })
                .where(eq(exitNodes.exitNodeId, exitNode.exitNodeId));
            exitNode.capabilities = reportedCapabilities;

            if (
                presharedKeysEnabled() &&
                supportedPresharedKeys !==
                    exitNodeSupportsPresharedKeys(exitNode)
            ) {
                // Not awaited: gerbil is waiting for its config
                resyncExitNodeClients(exitNode.exitNodeId).catch((error) =>
                    logger.error(
                        `Failed to resync the clients of exit node ${exitNode.exitNodeId}: ${error}`
                    )
                );
            }
        }

        const configResponse = await generateGerbilConfig(
            exitNode,
            authenticated
        );

        // The peers carry preshared keys, so they are left out of the log
        logger.debug("Sending config: ", {
            ...configResponse,
            peers: `${configResponse.peers.length} peer(s)`
        });

        return res.status(HttpCode.OK).send(configResponse);
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "An error occurred..."
            )
        );
    }
}

// An upgraded or downgraded gerbil starts or stops applying preshared keys
// from the config it is about to get. The clients connected to it still hold
// what they were given when they registered, so send them a sync to pick up
// the change. Sites need nothing: a newt whose tunnel stops answering
// registers again by itself.
async function resyncExitNodeClients(exitNodeId: number) {
    const rows = await db
        .select()
        .from(olms)
        .innerJoin(clients, eq(olms.clientId, clients.clientId))
        .where(eq(clients.exitNodeId, exitNodeId));
    for (const row of rows) {
        try {
            await sendOlmSyncMessage(row.olms, row.clients);
        } catch (error) {
            logger.error(
                `Failed to resync client ${row.clients.clientId} after its exit node changed: ${error}`
            );
        }
    }
}

export async function generateGerbilConfig(
    exitNode: ExitNode,
    // Whether the peers may carry their preshared keys: only for a caller
    // that presented the Gerbil shared secret
    includePresharedKeys: boolean = false
) {
    const sitesRes = await db
        .select()
        .from(sites)
        .where(
            and(
                eq(sites.exitNodeId, exitNode.exitNodeId),
                isNotNull(sites.pubKey),
                isNotNull(sites.exitNodeSubnet)
            )
        );

    const clientsRes = await db
        .select()
        .from(clients)
        .where(
            and(
                eq(clients.exitNodeId, exitNode.exitNodeId),
                isNotNull(clients.pubKey),
                isNotNull(clients.exitNodeSubnet)
            )
        );

    let peers: GetConfigResponse["peers"] = [];

    // The peers must get the same preshared keys their newt or olm was given
    // when it registered, or gerbil would drop their handshakes after a
    // restart. Those depend on the agent versions, so look them up.
    const newtVersionBySiteId = new Map<number, string | null>();
    const olmVersionByClientId = new Map<number, string | null>();
    if (includePresharedKeys && presharedKeysEnabled()) {
        const [newtRows, olmRows] = await Promise.all([
            sitesRes.length > 0
                ? db
                      .select({
                          siteId: newts.siteId,
                          version: newts.version
                      })
                      .from(newts)
                      .where(
                          inArray(
                              newts.siteId,
                              sitesRes.map((site) => site.siteId)
                          )
                      )
                : [],
            clientsRes.length > 0
                ? db
                      .select({
                          clientId: olms.clientId,
                          version: olms.version
                      })
                      .from(olms)
                      .where(
                          inArray(
                              olms.clientId,
                              clientsRes.map((client) => client.clientId)
                          )
                      )
                : []
        ]);
        for (const row of newtRows) {
            if (row.siteId !== null) {
                newtVersionBySiteId.set(row.siteId, row.version);
            }
        }
        for (const row of olmRows) {
            if (row.clientId !== null) {
                olmVersionByClientId.set(row.clientId, row.version);
            }
        }
    }

    const sitePeers = await Promise.all(
        sitesRes.map(async (site) => {
            if (site.type === "wireguard") {
                return {
                    publicKey: site.pubKey,
                    allowedIps: await getAllowedIps(site.siteId)
                };
            } else if (site.type === "newt") {
                return {
                    publicKey: site.pubKey,
                    allowedIps: [site.exitNodeSubnet!],
                    presharedKey: includePresharedKeys
                        ? sitePresharedKey(
                              {
                                  siteId: site.siteId,
                                  pubKey: site.pubKey,
                                  version: newtVersionBySiteId.get(site.siteId)
                              },
                              exitNode
                          )
                        : undefined
                };
            }
            return {
                publicKey: null,
                allowedIps: []
            };
        })
    );

    const clientPeers = clientsRes.map((client) => {
        return {
            publicKey: client.pubKey,
            allowedIps: [client.exitNodeSubnet!],
            presharedKey: includePresharedKeys
                ? clientExitNodePresharedKey(
                      {
                          clientId: client.clientId,
                          pubKey: client.pubKey,
                          version: olmVersionByClientId.get(client.clientId)
                      },
                      exitNode
                  )
                : undefined
        };
    });

    peers = [...sitePeers, ...clientPeers];

    const trustedUpstreams = await getTrustedUpstreams(exitNode.exitNodeId);

    const configResponse: GetConfigResponse = {
        listenPort: exitNode.listenPort || 51820,
        relayPort: resolveRelayPort(exitNode.relayPort),
        ipAddress: exitNode.address,
        peers,
        trustedUpstreams
    };

    return configResponse;
}

// Endpoints of every gerbil exit node except the one asking. Gerbil accepts
// PROXY protocol headers from these when they forward SNI connections to it.
export async function getTrustedUpstreams(
    exitNodeId: number
): Promise<string[]> {
    const gerbilNodes = await db
        .select({ endpoint: exitNodes.endpoint })
        .from(exitNodes)
        .where(
            and(
                eq(exitNodes.type, "gerbil"),
                ne(exitNodes.exitNodeId, exitNodeId)
            )
        );

    return [
        ...new Set(
            gerbilNodes
                .map((node) => node.endpoint?.trim())
                .filter((endpoint): endpoint is string => !!endpoint)
        )
    ];
}

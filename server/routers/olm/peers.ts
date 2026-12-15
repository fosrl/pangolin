import { sendToClient, sendToClientsBatch } from "#dynamic/routers/ws";
import { clientSitesAssociationsCache, db, olms } from "@server/db";
import { canCompress } from "@server/lib/clientVersionChecks";
import logger from "@server/logger";
import { and, eq, inArray } from "drizzle-orm";
import { Alias } from "yaml";

export async function addPeer(
    clientId: number,
    peer: {
        siteId: number;
        name: string;
        publicKey: string;
        endpoint: string;
        relayEndpoint: string;
        serverIP: string | null;
        serverPort: number | null;
        remoteSubnets: string[] | null; // optional, comma-separated list of subnets that this site can access
        aliases: Alias[];
        localEndpoints?: string[]; // optional, list of local endpoints for the peer
        presharedKey?: string; // see clientSitePresharedKey in server/lib/presharedKeys.ts
    },
    olmId?: string,
    version?: string | null
) {
    if (!olmId) {
        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.clientId, clientId))
            .limit(1);
        if (!olm) {
            return; // ignore this because an olm might not be associated with the client anymore
        }
        olmId = olm.olmId;
        version = olm.version;
    }

    await sendToClient(
        olmId,
        {
            type: "olm/wg/peer/add",
            data: {
                siteId: peer.siteId,
                name: peer.name,
                publicKey: peer.publicKey,
                endpoint: peer.endpoint,
                localEndpoints: peer.localEndpoints,
                relayEndpoint: peer.relayEndpoint,
                serverIP: peer.serverIP,
                serverPort: peer.serverPort,
                remoteSubnets: peer.remoteSubnets, // optional, comma-separated list of subnets that this site can access
                aliases: peer.aliases,
                presharedKey: peer.presharedKey
            }
        },
        { incrementConfigVersion: true, compress: canCompress(version, "olm") }
    ).catch((error) => {
        logger.warn(`Error sending message:`, error);
    });

    logger.info(`Added peer ${peer.publicKey} to olm ${olmId}`);
}

export async function deletePeer(
    clientId: number,
    siteId: number,
    publicKey: string,
    olmId?: string,
    version?: string | null
) {
    if (!olmId) {
        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.clientId, clientId))
            .limit(1);
        if (!olm) {
            return;
        }
        olmId = olm.olmId;
        version = olm.version;
    }

    await sendToClient(
        olmId,
        {
            type: "olm/wg/peer/remove",
            data: {
                publicKey,
                siteId: siteId
            }
        },
        { incrementConfigVersion: true, compress: canCompress(version, "olm") }
    ).catch((error) => {
        logger.warn(`Error sending message:`, error);
    });

    logger.info(`Deleted peer ${publicKey} from olm ${olmId}`);
}

export async function updatePeer(
    clientId: number,
    peer: {
        siteId: number;
        publicKey: string;
        endpoint: string;
        relayEndpoint?: string;
        serverIP?: string | null;
        serverPort?: number | null;
        remoteSubnets?: string[] | null; // optional, comma-separated list of subnets that
        aliases?: Alias[] | null;
        // Send it whenever publicKey is a new key for the site: olm clears
        // the key of a peer whose public key changes without one.
        presharedKey?: string;
    },
    olmId?: string,
    version?: string | null
) {
    if (!olmId) {
        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.clientId, clientId))
            .limit(1);
        if (!olm) {
            return;
        }
        olmId = olm.olmId;
        version = olm.version;
    }

    await sendToClient(
        olmId,
        {
            type: "olm/wg/peer/update",
            data: {
                siteId: peer.siteId,
                publicKey: peer.publicKey,
                endpoint: peer.endpoint,
                relayEndpoint: peer.relayEndpoint,
                serverIP: peer.serverIP,
                serverPort: peer.serverPort,
                remoteSubnets: peer.remoteSubnets,
                aliases: peer.aliases,
                presharedKey: peer.presharedKey
            }
        },
        { incrementConfigVersion: true, compress: canCompress(version, "olm") }
    ).catch((error) => {
        logger.warn(`Error sending message:`, error);
    });

    logger.info(`Updated peer ${peer.publicKey} on olm ${olmId}`);
}

export async function updatePeersBatch(
    updates: {
        clientId: number;
        peer: {
            siteId: number;
            publicKey: string;
            endpoint: string;
            relayEndpoint?: string;
            serverIP?: string | null;
            serverPort?: number | null;
            remoteSubnets?: string[] | null;
            aliases?: Alias[] | null;
            presharedKey?: string;
        };
        olmId: string;
        version?: string | null;
    }[]
) {
    if (updates.length === 0) {
        return;
    }

    await sendToClientsBatch(
        updates.map((item) => ({
            clientId: item.olmId,
            message: {
                type: "olm/wg/peer/update",
                data: {
                    siteId: item.peer.siteId,
                    publicKey: item.peer.publicKey,
                    endpoint: item.peer.endpoint,
                    relayEndpoint: item.peer.relayEndpoint,
                    serverIP: item.peer.serverIP,
                    serverPort: item.peer.serverPort,
                    remoteSubnets: item.peer.remoteSubnets,
                    aliases: item.peer.aliases,
                    presharedKey: item.peer.presharedKey
                }
            },
            options: {
                incrementConfigVersion: true,
                compress: canCompress(item.version, "olm")
            }
        }))
    ).catch((error) => {
        logger.warn(`Error sending batched olm peer updates:`, error);
    });

    logger.info(`Updated ${updates.length} peer(s) on olms (batch)`);
}

export async function initPeerAddHandshake(
    clientId: number,
    peer: {
        siteId: number;
        exitNode: {
            publicKey: string;
            relayPort: number;
            endpoint: string;
        };
    },
    olmId?: string,
    chainId?: string
) {
    if (!olmId) {
        const [olm] = await db
            .select()
            .from(olms)
            .where(eq(olms.clientId, clientId))
            .limit(1);
        if (!olm) {
            return;
        }
        olmId = olm.olmId;
    }

    await sendToClient(
        olmId,
        {
            type: "olm/wg/peer/holepunch/site/add",
            data: {
                siteId: peer.siteId,
                exitNode: {
                    publicKey: peer.exitNode.publicKey,
                    relayPort: peer.exitNode.relayPort,
                    endpoint: peer.exitNode.endpoint
                },
                chainId
            }
        },
        { incrementConfigVersion: true }
    ).catch((error) => {
        logger.warn(`Error sending message:`, error);
    });

    // update the clientSiteAssociationsCache to make the isJitMode flag false so that JIT mode is disabled for this site if it restarts or something after the connection
    await db
        .update(clientSitesAssociationsCache)
        .set({ isJitMode: false })
        .where(
            and(
                eq(clientSitesAssociationsCache.clientId, clientId),
                eq(clientSitesAssociationsCache.siteId, peer.siteId)
            )
        );

    logger.info(
        `Initiated peer add handshake for site ${peer.siteId} to olm ${olmId}`
    );
}

export async function deletePeersBatch(
    peers: {
        clientId: number;
        siteId: number;
        publicKey: string;
        olmId?: string;
        version?: string | null;
    }[]
) {
    if (peers.length === 0) {
        return;
    }

    const unresolvedClientIds = peers
        .filter((peer) => !peer.olmId)
        .map((peer) => peer.clientId);

    const olmByClientId = new Map<
        number,
        { olmId: string; version: string | null }
    >();

    if (unresolvedClientIds.length > 0) {
        const olmRows = await db
            .select({
                clientId: olms.clientId,
                olmId: olms.olmId,
                version: olms.version
            })
            .from(olms)
            .where(inArray(olms.clientId, unresolvedClientIds));

        for (const row of olmRows) {
            if (row.clientId !== null) {
                olmByClientId.set(row.clientId, {
                    olmId: row.olmId,
                    version: row.version
                });
            }
        }
    }

    const batchPayloads = peers
        .map((peer) => {
            const resolved = peer.olmId
                ? { olmId: peer.olmId, version: peer.version ?? null }
                : olmByClientId.get(peer.clientId);
            if (!resolved) {
                return null;
            }

            return {
                clientId: resolved.olmId,
                message: {
                    type: "olm/wg/peer/remove",
                    data: {
                        publicKey: peer.publicKey,
                        siteId: peer.siteId
                    }
                },
                options: {
                    incrementConfigVersion: true,
                    compress: canCompress(
                        peer.version ?? resolved.version,
                        "olm"
                    )
                }
            };
        })
        .filter((payload) => payload !== null);

    if (batchPayloads.length === 0) {
        return;
    }

    await sendToClientsBatch(batchPayloads).catch((error) => {
        logger.warn(`Error sending batched olm peer removals:`, error);
    });

    logger.info(`Deleted ${batchPayloads.length} peer(s) from olms (batch)`);
}

export async function initPeerAddHandshakeBatch(
    handshakes: {
        clientId: number;
        peer: {
            siteId: number;
            exitNode: {
                publicKey: string;
                relayPort: number;
                endpoint: string;
            };
        };
        olmId: string;
        chainId?: string;
    }[]
) {
    if (handshakes.length === 0) {
        return;
    }

    await sendToClientsBatch(
        handshakes.map((item) => ({
            clientId: item.olmId,
            message: {
                type: "olm/wg/peer/holepunch/site/add",
                data: {
                    siteId: item.peer.siteId,
                    exitNode: {
                        publicKey: item.peer.exitNode.publicKey,
                        relayPort: item.peer.exitNode.relayPort,
                        endpoint: item.peer.exitNode.endpoint
                    },
                    chainId: item.chainId
                }
            },
            options: { incrementConfigVersion: true }
        }))
    ).catch((error) => {
        logger.warn(`Error sending batched olm handshakes:`, error);
    });

    // One update per site instead of one per handshake
    const clientIdsBySiteId = new Map<number, number[]>();
    for (const item of handshakes) {
        const clientIds = clientIdsBySiteId.get(item.peer.siteId);
        if (clientIds) {
            clientIds.push(item.clientId);
        } else {
            clientIdsBySiteId.set(item.peer.siteId, [item.clientId]);
        }
    }

    await Promise.all(
        Array.from(clientIdsBySiteId.entries()).map(([siteId, clientIds]) =>
            db
                .update(clientSitesAssociationsCache)
                .set({ isJitMode: false })
                .where(
                    and(
                        eq(clientSitesAssociationsCache.siteId, siteId),
                        inArray(
                            clientSitesAssociationsCache.clientId,
                            clientIds
                        )
                    )
                )
        )
    );

    logger.info(
        `Initiated ${handshakes.length} peer add handshake(s) to olms (batch)`
    );
}

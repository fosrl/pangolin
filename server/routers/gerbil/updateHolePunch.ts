import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    clients,
    newts,
    olms,
    Site,
    sites,
    clientSitesAssociationsCache,
    exitNodes,
    ExitNode,
    orgs
} from "@server/db";
import { db, primaryDb } from "@server/db";
import { eq, and, inArray, sql } from "drizzle-orm";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { validateNewtSessionToken } from "@server/auth/sessions/newt";
import { validateOlmSessionToken } from "@server/auth/sessions/olm";
import { checkExitNodeOrg } from "#dynamic/lib/exitNodes";
import { updatePeer as updateOlmPeer } from "../olm/peers";
import { updatePeersBatch as updateNewtPeersBatch } from "../newt/peers";
import { punchPeers } from "../olm/punchPeers";
import { formatEndpoint } from "@server/lib/ip";
import { createLocalCache } from "@server/lib/createLocalCache";
import { readRowsIfChanged } from "@server/lib/changedRead";
import {
    recordClientHolePunch,
    recordSiteHolePunch
} from "@server/lib/holePunchAccumulator";

// Define Zod schema for request validation
const updateHolePunchSchema = z.object({
    olmId: z.string().optional(),
    newtId: z.string().optional(),
    token: z.string(),
    ip: z.string(),
    port: z.number(),
    timestamp: z.number(),
    publicKey: z.string(),
    reachableAt: z.string().optional(),
    exitNodePublicKey: z.string().optional()
});

// New response type with multi-peer destination support
interface PeerDestination {
    destinationIP: string;
    destinationPort: number;
    // The site's WireGuard public key. Gerbil uses it to send each handshake
    // initiation only to the site it is for; older gerbils ignore it.
    publicKey?: string;
}

// Gerbil names itself in every hole punch, and a node's key and ID don't
// change while it runs, so don't ask the database each time. Only nodes that
// were found are kept.
const EXIT_NODE_CACHE_TTL_SECONDS = 60;
const exitNodeByPublicKey = createLocalCache(100, EXIT_NODE_CACHE_TTL_SECONDS);

async function getExitNodeByPublicKey(
    publicKey: string
): Promise<ExitNode | undefined> {
    const cached = exitNodeByPublicKey.get<ExitNode>(publicKey);
    if (cached) return cached;
    const [exitNode] = await db
        .select()
        .from(exitNodes)
        .where(eq(exitNodes.publicKey, publicKey));
    if (exitNode) exitNodeByPublicKey.set(publicKey, exitNode);
    return exitNode;
}

const clientSiteColumns = {
    siteId: sites.siteId,
    newtId: newts.newtId,
    subnet: sites.exitNodeSubnet,
    listenPort: sites.listenPort,
    publicKey: sites.publicKey,
    endpoint: clientSitesAssociationsCache.endpoint,
    associationPublicKey: clientSitesAssociationsCache.publicKey,
    isRelayed: clientSitesAssociationsCache.isRelayed,
    isJitMode: clientSitesAssociationsCache.isJitMode
};

/**
 * The sites of a client that are on an exit node. Asked on every hole punch
 * of the client, and the list can be long, so it is only sent when it changed.
 */
function getClientSitesOnExitNode(clientId: number, exitNodeId: number) {
    return readRowsIfChanged(
        `clientSites:${clientId}:${exitNodeId}`,
        db,
        clientSiteColumns,
        (columns) =>
            db
                .select(columns)
                .from(sites)
                .innerJoin(
                    clientSitesAssociationsCache,
                    eq(sites.siteId, clientSitesAssociationsCache.siteId)
                )
                .innerJoin(newts, eq(sites.siteId, newts.siteId))
                .where(
                    and(
                        eq(sites.exitNodeId, exitNodeId),
                        eq(clientSitesAssociationsCache.clientId, clientId)
                    )
                ),
        sql`${sites.siteId}, ${newts.newtId}`
    );
}

export async function updateHolePunch(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        // Validate request parameters
        const parsedParams = updateHolePunchSchema.safeParse(req.body);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const {
            olmId,
            newtId,
            ip,
            port,
            timestamp,
            token,
            reachableAt,
            publicKey, // this is the client's current public key for this session
            exitNodePublicKey
        } = parsedParams.data;

        let exitNode: ExitNode | undefined;
        if (exitNodePublicKey) {
            exitNode = await getExitNodeByPublicKey(exitNodePublicKey);
        } else {
            // FOR BACKWARDS COMPATIBILITY IF GERBIL IS STILL =<1.1.0
            [exitNode] = await db.select().from(exitNodes).limit(1);
        }

        if (!exitNode) {
            logger.warn(
                `Exit node not found for publicKey: ${exitNodePublicKey}`
            );
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Exit node not found")
            );
        }

        const destinations = await updateAndGenerateEndpointDestinations(
            olmId,
            newtId,
            ip,
            port,
            timestamp,
            token,
            publicKey,
            exitNode
        );

        // logger.debug(
        //     `Returning ${destinations.length} peer destinations for olmId: ${olmId} or newtId: ${newtId}: ${JSON.stringify(destinations, null, 2)}`
        // );

        // Return the new multi-peer structure
        return res.status(HttpCode.OK).send({
            destinations: destinations
        });
    } catch (error) {
        // Stale clients keep hole punching, so these are expected and would
        // flood the log
        if (!(
            error instanceof Error &&
            ["Unauthorized", "Exit node not allowed"].includes(error.message)
        )) {
            logger.error(error);
        }
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "An error occurred..."
            )
        );
    }
}

export async function updateAndGenerateEndpointDestinations(
    olmId: string | undefined,
    newtId: string | undefined,
    ip: string,
    port: number,
    timestamp: number,
    token: string,
    publicKey: string,
    exitNode: ExitNode,
    checkOrg = false
) {
    let currentSiteId: number | undefined;
    const destinations: PeerDestination[] = [];

    if (olmId) {
        // logger.debug(
        //     `Got hole punch with ip: ${ip}, port: ${port} for olmId: ${olmId}`
        // );

        const { session, olm: olmSession } =
            await validateOlmSessionToken(token);
        if (!session || !olmSession) {
            logger.debug(
                `Hole punch with invalid or expired token from olm ${olmId} at ${ip}:${port}`
            );
            throw new Error("Unauthorized");
        }

        if (olmId !== olmSession.olmId) {
            logger.warn(`Olm ID mismatch: ${olmId} !== ${olmSession.olmId}`);
            throw new Error("Unauthorized");
        }

        // Read along with the session just now
        const olm = olmSession;
        if (!olm.clientId) {
            logger.warn(`Olm has no client: ${olmId}`);
            throw new Error("Olm not found");
        }

        // Read from the primary: the register handler may have just changed
        // the public key, and a stale key here would skip the endpoint push.
        const [updatedClient] = await primaryDb
            .select({
                clientId: clients.clientId,
                orgId: clients.orgId,
                pubKey: clients.pubKey
            })
            .from(clients)
            .where(eq(clients.clientId, olm.clientId))
            .limit(1);

        if (!updatedClient) {
            logger.warn(`Client not found for olm: ${olmId}`);
            throw new Error("Client not found");
        }

        // The timestamp goes to the cache now and to the database in the next
        // batch; handleOlmRegisterMessage reads it from the cache.
        await recordClientHolePunch(updatedClient.clientId, timestamp);

        if (
            checkOrg &&
            (await checkExitNodeOrg(exitNode.exitNodeId, updatedClient.orgId))
        ) {
            // not allowed
            logger.warn(
                `Exit node ${exitNode.exitNodeId} is not allowed for org ${updatedClient.orgId}`
            );
            throw new Error("Exit node not allowed");
        }

        // Get sites that are on this specific exit node and connected to this client
        const sitesOnExitNode = await getClientSitesOnExitNode(
            olm.clientId,
            exitNode.exitNodeId
        );

        // Format the endpoint properly for both IPv4 and IPv6
        const formattedEndpoint = formatEndpoint(ip, port);

        // Determine which rows actually need updating and whether the endpoint
        // (as opposed to only the publicKey) changed for any of them.
        const siteIdsToUpdate: number[] = [];
        const sitesWithNewtsToUpdate: { siteId: number; newtId: string }[] = [];
        const relayedSiteIds: number[] = [];
        let endpointChanged = false;
        for (const site of sitesOnExitNode) {
            if (
                site.endpoint === formattedEndpoint &&
                site.associationPublicKey === publicKey
            ) {
                continue;
            }
            siteIdsToUpdate.push(site.siteId);
            if (!site.isRelayed && !site.isJitMode) {
                sitesWithNewtsToUpdate.push({
                    siteId: site.siteId,
                    newtId: site.newtId
                });
            } else if (site.isRelayed && !site.isJitMode) {
                relayedSiteIds.push(site.siteId);
            }
            if (site.endpoint !== formattedEndpoint) {
                endpointChanged = true;
            }
        }

        if (siteIdsToUpdate.length > 0) {
            // Single bulk update for all affected rows for this client on this exit node
            await db
                .update(clientSitesAssociationsCache)
                .set({
                    endpoint: formattedEndpoint,
                    publicKey: publicKey
                })
                .where(
                    and(
                        eq(clientSitesAssociationsCache.clientId, olm.clientId),
                        inArray(
                            clientSitesAssociationsCache.siteId,
                            siteIdsToUpdate
                        )
                    )
                );

            // Only trigger downstream peer updates once per hole punch: the
            // endpoint is the same for every site on this exit node, and
            // handleClientEndpointChange already fans out to all connected
            // sites for this client.
            if (endpointChanged && updatedClient.pubKey === publicKey) {
                logger.info(
                    `ClientSitesAssociationsCache for client ${olm.clientId} endpoint changed to ${formattedEndpoint} for ${siteIdsToUpdate.length} site(s) on exit node ${exitNode.exitNodeId}`
                );
                handleClientEndpointChange(
                    sitesWithNewtsToUpdate,
                    olm.clientId,
                    formattedEndpoint,
                    olm.jitModeDisabled
                ).catch((error) => {
                    logger.error(
                        `Failed to handle client endpoint change for client ${olm.clientId}: ${error}`
                    );
                });

                // Relayed sites keep relaying, but the client's new network
                // may allow a direct connection
                punchPeers({
                    clientId: olm.clientId,
                    siteIds: relayedSiteIds
                }).catch((error) => {
                    logger.error(
                        `Failed to hole punch relayed sites for client ${olm.clientId}: ${error}`
                    );
                });
            }
        }

        // logger.debug(
        //     `Updated ${sitesOnExitNode.length} sites on exit node ${exitNode.exitNodeId}`
        // );

        // Create a list of the destinations from the sites
        for (const site of sitesOnExitNode) {
            if (site.subnet && site.listenPort) {
                destinations.push({
                    destinationIP: site.subnet.split("/")[0],
                    destinationPort: site.listenPort || 1, // this satisfies gerbil for now but should be reevaluated
                    publicKey: site.publicKey ?? undefined
                });
            }
        }
    } else if (newtId) {
        // logger.debug(
        //     `Got hole punch with ip: ${ip}, port: ${port} for newtId: ${newtId}`
        // );

        const { session, newt: newtSession } =
            await validateNewtSessionToken(token);

        if (!session || !newtSession) {
            logger.debug(
                `Hole punch with invalid or expired token from newt ${newtId} at ${ip}:${port}`
            );
            throw new Error("Unauthorized");
        }

        if (newtId !== newtSession.newtId) {
            logger.warn(
                `Newt ID mismatch: ${newtId} !== ${newtSession.newtId}`
            );
            throw new Error("Unauthorized");
        }

        // Read along with the session just now
        const newt = newtSession;
        if (!newt.siteId) {
            logger.warn(`Newt has no site: ${newtId}`);
            throw new Error("Newt not found");
        }

        // Read from the primary: whether the endpoint changed decides if we
        // write at all, so a stale replica row could skip a real change.
        const [site] = await primaryDb
            .select({
                siteId: sites.siteId,
                orgId: sites.orgId,
                endpoint: sites.endpoint,
                publicKey: sites.publicKey
            })
            .from(sites)
            .where(eq(sites.siteId, newt.siteId))
            .limit(1);

        if (!site) {
            logger.warn(`Site not found for newt: ${newtId}`);
            throw new Error("Site not found");
        }

        if (
            checkOrg &&
            (await checkExitNodeOrg(exitNode.exitNodeId, site.orgId))
        ) {
            // not allowed
            logger.warn(
                `Exit node ${exitNode.exitNodeId} is not allowed for org ${site.orgId}`
            );
            throw new Error("Exit node not allowed");
        }

        currentSiteId = newt.siteId;

        // Format the endpoint properly for both IPv4 and IPv6
        const formattedSiteEndpoint = formatEndpoint(ip, port);

        // Only write the row when the endpoint changed. The timestamp alone
        // goes to the cache and is written to the database in batches.
        if (site.endpoint !== formattedSiteEndpoint) {
            await db
                .update(sites)
                .set({
                    endpoint: formattedSiteEndpoint,
                    lastHolePunch: timestamp
                })
                .where(eq(sites.siteId, newt.siteId));
        }

        // handleNewtGetConfigMessage reads this from the cache.
        await recordSiteHolePunch(newt.siteId, timestamp);

        if (
            site.endpoint !== formattedSiteEndpoint &&
            site.publicKey == publicKey
        ) {
            // only trigger if the site's public key matches the current public key which means it has registered so we dont prematurely send the update
            logger.info(
                `Site ${newt.siteId} endpoint changed from ${site.endpoint} to ${formattedSiteEndpoint}`
            );
            // Handle any additional logic for endpoint change
            handleSiteEndpointChange(newt.siteId, formattedSiteEndpoint).catch(
                (error) => {
                    logger.error(
                        `Failed to handle site endpoint change for site ${newt.siteId}: ${error}`
                    );
                }
            );
            // Relayed clients aren't sent the endpoint above, and the site's
            // new network may allow a direct connection to them
            punchPeers({ siteId: newt.siteId }).catch((error) => {
                logger.error(
                    `Failed to hole punch relayed clients for site ${newt.siteId}: ${error}`
                );
            });
        }
    }
    return destinations;
}

async function handleSiteEndpointChange(siteId: number, newEndpoint: string) {
    // Alert all clients connected to this site that the endpoint has changed (only if NOT relayed)
    try {
        // Get site details
        const [site] = await db
            .select()
            .from(sites)
            .where(eq(sites.siteId, siteId))
            .limit(1);

        if (!site || !site.publicKey) {
            logger.warn(`Site ${siteId} not found or has no public key`);
            return;
        }

        // Get all non-relayed and not jit clients connected to this site
        const connectedClients = await db
            .select({
                online: clients.online,
                clientId: clients.clientId,
                olmId: olms.olmId,
                isRelayed: clientSitesAssociationsCache.isRelayed,
                isJitMode: clientSitesAssociationsCache.isJitMode
            })
            .from(clientSitesAssociationsCache)
            .innerJoin(
                clients,
                eq(clientSitesAssociationsCache.clientId, clients.clientId)
            )
            .innerJoin(olms, eq(olms.clientId, clients.clientId))
            .where(
                and(
                    eq(clients.online, true), // the client has to be online or it does not matter...
                    eq(clientSitesAssociationsCache.siteId, siteId),
                    eq(clientSitesAssociationsCache.isRelayed, false),
                    eq(clientSitesAssociationsCache.isJitMode, false)
                )
            );

        // Update each non-relayed client with the new site endpoint (in parallel)
        await Promise.allSettled(
            connectedClients.map(async (client) => {
                try {
                    await updateOlmPeer(
                        client.clientId,
                        {
                            siteId: siteId,
                            publicKey: site.publicKey!,
                            endpoint: newEndpoint
                        },
                        client.olmId
                    );
                    logger.debug(
                        `Updated client ${client.clientId} with new site ${siteId} endpoint: ${newEndpoint}`
                    );
                } catch (error) {
                    logger.error(
                        `Failed to update client ${client.clientId} with new site endpoint: ${error}`
                    );
                }
            })
        );
    } catch (error) {
        logger.error(
            `Error handling site endpoint change for site ${siteId}: ${error}`
        );
    }
}

async function handleClientEndpointChange(
    sitesWithNewtsToUpdate: { siteId: number; newtId: string }[],
    clientId: number,
    newEndpoint: string,
    jitModeDisabled: boolean
) {
    // Alert all sites connected to this client that the endpoint has changed (only if NOT relayed and NOT JIT MODE)
    try {
        // Get client details
        const [client] = await db
            .select()
            .from(clients)
            .where(eq(clients.clientId, clientId))
            .limit(1);

        if (!client || !client.pubKey) {
            logger.warn(`Client ${clientId} not found or has no public key`);
            return;
        }

        const [org] = await db
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, client.orgId))
            .limit(1);

        if (!org) {
            logger.warn(`Client ${clientId} org not found`);
            return;
        }

        if (
            sitesWithNewtsToUpdate.length > org.settingsJitModeLimit &&
            !jitModeDisabled
        ) {
            logger.warn(
                `Client ${clientId} has ${sitesWithNewtsToUpdate.length} connected sites so the client will be in jit mode anyway, skipping endpoint updates`
            );
            return;
        }

        // Update every non-relayed site with the new client endpoint in one
        // batch. A client with JIT mode disabled can have thousands of sites
        // here.
        const publicKey = client.pubKey;
        await updateNewtPeersBatch(
            sitesWithNewtsToUpdate.map(({ siteId, newtId }) => ({
                siteId,
                newtId,
                publicKey,
                peer: { endpoint: newEndpoint }
            }))
        );
        logger.debug(
            `Updated ${sitesWithNewtsToUpdate.length} site(s) with new client ${clientId} endpoint: ${newEndpoint}`
        );
    } catch (error) {
        logger.error(
            `Error handling client endpoint change for client ${clientId}: ${error}`
        );
    }
}

import {
    clientSiteResourcesAssociationsCache,
    db,
    networks,
    SiteResource,
    siteNetworks,
    siteResources
} from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import {
    clients,
    clientSitesAssociationsCache,
    newts,
    Olm,
    olms,
    sites
} from "@server/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import logger from "@server/logger";
import { generateAliasConfig } from "@server/lib/ip";
import { generateRemoteSubnets } from "@server/lib/ip";
import { addPeersBatch as newtAddPeersBatch } from "@server/routers/newt/peers";
import { canCompress } from "@server/lib/clientVersionChecks";
import { parseSiteChainBatch, resolveNewtIdsBySite } from "./batchUtils";
import {
    clientSitePresharedKey,
    presharedKeysEnabled
} from "@server/lib/presharedKeys";

// Handles olm/wg/server/peer/add: the olm asks the server to add it as a peer on
// a site's newt and send back that site's config. A sync can ask for thousands
// of sites at once, so olm 1.28+ sends them batched (siteIds/chainIds) and gets
// one olm/wg/peer/add back with a peers list. Each step below runs one query for
// the whole batch. Sites that fail a check are left out of the reply, and olm
// retries them.
export const handleOlmServerPeerAddMessage: MessageHandler = async (
    context
) => {
    const { message, client: c } = context;
    const olm = c as Olm;

    if (!olm) {
        logger.warn("Olm not found");
        return;
    }

    const { siteIds, chainIds, isBatch } = parseSiteChainBatch(message.data);
    if (siteIds.length === 0) {
        return;
    }

    logger.info(
        `handleOlmServerPeerAddMessage: olm ${olm.olmId} asked to add ${siteIds.length} site(s)`
    );

    if (!olm.clientId) {
        logger.error(
            `handleOlmServerPeerAddMessage: Olm with ID ${olm.olmId} has no clientId`
        );
        return;
    }

    const [client] = await db
        .select()
        .from(clients)
        .where(and(eq(clients.clientId, olm.clientId)))
        .limit(1);

    if (!client) {
        logger.error(
            `handleOlmServerPeerAddMessage: Client with ID ${olm.clientId} not found`
        );
        return;
    }

    if (!client.pubKey) {
        logger.error(
            `handleOlmServerPeerAddMessage: Client with ID ${client.clientId} has no public key`
        );
        return;
    }

    const uniqueSiteIds = Array.from(new Set(siteIds));

    const [siteRows, associationRows, endpointRows, newtIdBySiteId] =
        await Promise.all([
            db.select().from(sites).where(inArray(sites.siteId, uniqueSiteIds)),
            // Same access check the handshake path does: only add the peer on
            // sites this client is associated with.
            db
                .select({ siteId: clientSitesAssociationsCache.siteId })
                .from(clientSitesAssociationsCache)
                .where(
                    and(
                        eq(
                            clientSitesAssociationsCache.clientId,
                            client.clientId
                        ),
                        inArray(
                            clientSitesAssociationsCache.siteId,
                            uniqueSiteIds
                        )
                    )
                ),
            // TODO: should we pick only the one from the site its talking to instead of any good current session?
            // limit(1): only one endpoint is needed, and a client with thousands
            // of sites would otherwise load every association row
            db
                .select({ endpoint: clientSitesAssociationsCache.endpoint })
                .from(clientSitesAssociationsCache)
                .where(
                    and(
                        eq(
                            clientSitesAssociationsCache.clientId,
                            client.clientId
                        ),
                        isNotNull(clientSitesAssociationsCache.endpoint),
                        eq(
                            clientSitesAssociationsCache.publicKey,
                            client.pubKey
                        ) // limit it to the current session its connected with otherwise the endpoint could be stale
                    )
                )
                .limit(1),
            resolveNewtIdsBySite(uniqueSiteIds)
        ]);

    const endpoint = endpointRows[0]?.endpoint;
    if (!endpoint) {
        logger.error(
            `handleOlmServerPeerAddMessage: No endpoint found for client ${client.clientId}`
        );
        return;
    }

    const siteById = new Map(siteRows.map((site) => [site.siteId, site]));
    const associatedSiteIds = new Set(associationRows.map((r) => r.siteId));

    const readySites: typeof siteRows = [];
    const readyChainIds: (string | undefined)[] = [];
    for (let i = 0; i < siteIds.length; i++) {
        const siteId = siteIds[i];
        const site = siteById.get(siteId);
        if (!site) {
            logger.warn(
                `handleOlmServerPeerAddMessage: Site with ID ${siteId} not found`
            );
            continue;
        }
        if (!site.endpoint) {
            logger.warn(
                `handleOlmServerPeerAddMessage: Site with ID ${siteId} has no endpoint`
            );
            continue;
        }
        if (!associatedSiteIds.has(siteId)) {
            logger.warn(
                `handleOlmServerPeerAddMessage: Client ${client.clientId} does not have access to site ${siteId}`
            );
            continue;
        }
        if (!newtIdBySiteId.has(siteId)) {
            logger.warn(
                `handleOlmServerPeerAddMessage: Newt not found for site ${siteId}`
            );
            continue;
        }
        readySites.push(site);
        readyChainIds.push(chainIds[i]);
    }

    if (readySites.length === 0) {
        return;
    }

    // Each site's peer gets the same preshared key on the newt and on this
    // olm. Whether it gets one depends on the stored versions of both, like
    // everywhere else the two ends are configured.
    const presharedKeyBySiteId = new Map<number, string | undefined>();
    if (presharedKeysEnabled()) {
        const [[olmRow], newtVersionRows] = await Promise.all([
            db
                .select({ version: olms.version })
                .from(olms)
                .where(eq(olms.olmId, olm.olmId))
                .limit(1),
            db
                .select({ siteId: newts.siteId, version: newts.version })
                .from(newts)
                .where(
                    inArray(
                        newts.siteId,
                        readySites.map((site) => site.siteId)
                    )
                )
        ]);
        const newtVersionBySiteId = new Map(
            newtVersionRows.map((row) => [row.siteId, row.version])
        );
        for (const site of readySites) {
            presharedKeyBySiteId.set(
                site.siteId,
                clientSitePresharedKey(
                    {
                        clientId: client.clientId,
                        pubKey: client.pubKey,
                        version: olmRow?.version
                    },
                    {
                        siteId: site.siteId,
                        publicKey: site.publicKey,
                        version: newtVersionBySiteId.get(site.siteId)
                    }
                )
            );
        }
    }

    // NOTE: here we are always starting direct to the peer and will relay later
    const clientAllowedIp = `${client.subnet.split("/")[0]}/32`; // we want to only allow from that client
    await newtAddPeersBatch(
        readySites.map((site) => ({
            siteId: site.siteId,
            newtId: newtIdBySiteId.get(site.siteId)!,
            peer: {
                publicKey: client.pubKey!,
                allowedIps: [clientAllowedIp],
                endpoint: endpoint, // this is the client's endpoint with reference to the site's exit node
                presharedKey: presharedKeyBySiteId.get(site.siteId)
            }
        }))
    );

    // Only the site resources this client has access to, for every site at once
    const readySiteIds = readySites.map((site) => site.siteId);
    const siteResourceRows = await db
        .select({
            siteResource: siteResources,
            siteId: siteNetworks.siteId
        })
        .from(siteResources)
        .innerJoin(
            clientSiteResourcesAssociationsCache,
            eq(
                siteResources.siteResourceId,
                clientSiteResourcesAssociationsCache.siteResourceId
            )
        )
        .innerJoin(networks, eq(siteResources.networkId, networks.networkId))
        .innerJoin(
            siteNetworks,
            and(
                eq(networks.networkId, siteNetworks.networkId),
                inArray(siteNetworks.siteId, readySiteIds)
            )
        )
        .where(
            eq(clientSiteResourcesAssociationsCache.clientId, client.clientId)
        );

    const siteResourcesBySiteId = new Map<number, SiteResource[]>();
    for (const row of siteResourceRows) {
        const list = siteResourcesBySiteId.get(row.siteId);
        if (list) {
            list.push(row.siteResource);
        } else {
            siteResourcesBySiteId.set(row.siteId, [row.siteResource]);
        }
    }

    const peers = readySites.map((site, i) => {
        const resources = siteResourcesBySiteId.get(site.siteId) ?? [];
        return {
            siteId: site.siteId,
            name: site.name,
            endpoint: site.endpoint,
            localEndpoints: site.localEndpoints
                ? JSON.parse(site.localEndpoints)
                : undefined,
            publicKey: site.publicKey,
            serverIP: site.address,
            serverPort: site.listenPort,
            remoteSubnets: generateRemoteSubnets(resources),
            aliases: generateAliasConfig(resources),
            chainId: readyChainIds[i],
            presharedKey: presharedKeyBySiteId.get(site.siteId)
        };
    });

    if (isBatch) {
        return {
            message: {
                type: "olm/wg/peer/add",
                data: { peers }
            },
            options: {
                compress: canCompress(olm.version, "olm")
            },
            broadcast: false,
            excludeSender: false
        };
    }

    return {
        message: {
            type: "olm/wg/peer/add",
            data: peers[0]
        },
        broadcast: false,
        excludeSender: false
    };
};

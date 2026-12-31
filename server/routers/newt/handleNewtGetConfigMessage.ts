import { z } from "zod";
import { MessageHandler } from "@server/routers/ws";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { db, ExitNode, exitNodes, Newt, sites } from "@server/db";
import { eq } from "drizzle-orm";
import { sendToExitNode } from "#dynamic/lib/exitNodes";
import { buildClientConfigurationForNewtClient } from "./buildConfiguration";
import { convertTargetsIfNecessary } from "../client/targets";
import {
    canCompress,
    supportsCertReferences
} from "@server/lib/clientVersionChecks";
import { dedupeCertsForTargets, getTunnelIpv6 } from "@server/lib/ip";
import { getOrgIpv6Prefix } from "@server/lib/orgIpv6Prefix";
import { waitForSiteRebuildIdle } from "@server/lib/rebuildClientAssociations";
import { getSiteLastHolePunch } from "@server/lib/holePunchAccumulator";
import { sendLocalEndpointsToClients } from "./localEndpoints";

export const handleNewtGetConfigMessage: MessageHandler = async (context) => {
    const { message, client, sendToClient } = context;
    const newt = client as Newt;

    const now = new Date().getTime() / 1000;

    logger.debug("Handling Newt get config message!");

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    if (!newt.siteId) {
        logger.warn("Newt has no site!"); // TODO: Maybe we create the site here?
        return;
    }

    const { publicKey, port, localEndpoints, chainId } = message.data;
    const siteId = newt.siteId;

    // Get the current site data
    const [existingSite] = await db
        .select()
        .from(sites)
        .where(eq(sites.siteId, siteId));

    if (!existingSite) {
        logger.warn("handleGetConfigMessage: Site not found");
        return;
    }

    // we need to wait for hole punch success
    if (!existingSite.endpoint) {
        logger.debug(
            `In newt get config: existing site ${existingSite.siteId} has no endpoint, skipping`
        );
        return;
    }

    if (existingSite.publicKey !== publicKey) {
        // TODO: somehow we should make sure a recent hole punch has happened if this occurs (hole punch could be from the last restart if done quickly)
    }

    // Hole punch times are kept in the cache and written to the database in
    // batches, so the column alone can be up to a flush interval old.
    const lastHolePunch = await getSiteLastHolePunch(
        siteId,
        existingSite.lastHolePunch
    );
    if (lastHolePunch && now - lastHolePunch > 12) {
        logger.warn(
            `Site last hole punch is too old; skipping this register. The site is failing to hole punch and identify its network address with the server. Can the site reach the server on its Relay UDP port?`
        );
        return;
    }

    await waitForSiteRebuildIdle(siteId);

    // update the endpoint and the public key
    const [site] = await db
        .update(sites)
        .set({
            publicKey,
            listenPort: port,
            localEndpoints: localEndpoints
                ? JSON.stringify(localEndpoints)
                : null
        })
        .where(eq(sites.siteId, siteId))
        .returning();

    if (!site) {
        logger.error("handleGetConfigMessage: Failed to update site");
        return;
    }

    // A restarted newt usually listens on another port, and clients that stayed
    // connected would keep trying the old one
    if (site.localEndpoints !== existingSite.localEndpoints) {
        sendLocalEndpointsToClients(siteId, localEndpoints ?? []).catch(
            (error) => {
                logger.error(
                    `Failed to send new local endpoints of site ${siteId} to its clients: ${error}`
                );
            }
        );
    }

    let exitNode: ExitNode | undefined;
    if (site.exitNodeId) {
        [exitNode] = await db
            .select()
            .from(exitNodes)
            .where(eq(exitNodes.exitNodeId, site.exitNodeId))
            .limit(1);
        if (
            exitNode?.reachableAt &&
            existingSite.exitNodeSubnet &&
            existingSite.listenPort
        ) {
            const payload = {
                oldDestination: {
                    destinationIP: existingSite.exitNodeSubnet?.split("/")[0],
                    destinationPort: existingSite.listenPort || 1 // this satisfies gerbil for now but should be reevaluated
                },
                newDestination: {
                    destinationIP: site.exitNodeSubnet?.split("/")[0],
                    destinationPort: site.listenPort || 1, // this satisfies gerbil for now but should be reevaluated
                    // The key newt registered with, so gerbil routes
                    // handshakes to it straight away; older gerbils ignore it.
                    publicKey: site.publicKey ?? undefined
                }
            };

            await sendToExitNode(exitNode, {
                remoteType: "remoteExitNode/update-proxy-mapping",
                localPath: "/update-proxy-mapping",
                method: "POST",
                data: payload
            });
        }
    }

    const { peers, targets, clientIdentities } =
        await buildClientConfigurationForNewtClient(site, exitNode);

    // Older newt clients only understand inline tlsCert/tlsKey on each
    // target, so only switch to certId references once we know the client
    // can resolve them.
    let dedupedTargets = targets;
    let certs: { id: string; cert: string; key: string }[] = [];
    if (supportsCertReferences(newt.version)) {
        ({ targets: dedupedTargets, certs } = dedupeCertsForTargets(targets));
    }

    const targetsToSend = await convertTargetsIfNecessary(
        newt.newtId,
        dedupedTargets
    ); // for backward compatibility with old newt versions that don't support the new target format

    return {
        message: {
            type: "newt/wg/receive-config",
            data: {
                ipAddress: site.address,
                // optional: newt without IPv6 support ignores it
                ipv6Address: getTunnelIpv6(
                    site.address,
                    await getOrgIpv6Prefix(site.orgId)
                ),
                peers,
                targets: targetsToSend,
                certs,
                clientIdentities,
                chainId: chainId
            }
        },
        options: {
            compress: canCompress(newt.version, "newt")
        },
        broadcast: false,
        excludeSender: false
    };
};

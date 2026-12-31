import { db, ExitNode, exitNodes, orgs, primaryDb } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { clearSyncPending } from "#dynamic/routers/ws";
import {
    clients,
    clientSitesAssociationsCache,
    Olm,
    olms,
    sites
} from "@server/db";
import { and, count, eq, inArray, ne, notInArray, or } from "drizzle-orm";
import logger from "@server/logger";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import { checkDevicePosture } from "#dynamic/lib/devicePosture";
import { validateSessionToken } from "@server/auth/sessions/app";
import { encodeHexLowerCase } from "@oslojs/encoding";
import { sha256 } from "@oslojs/crypto/sha2";
import { getUserDeviceName } from "@server/db/names";
import { buildSiteConfigurationForOlmClient } from "./buildConfiguration";
import { buildOlmDnsConfig } from "./dnsConfig";
import { OlmErrorCodes, sendOlmError } from "./error";
import { handleFingerprintInsertion } from "./fingerprintingUtils";
import { build } from "@server/build";
import { canCompress } from "@server/lib/clientVersionChecks";
import { getOlmVersionUpdate } from "@server/lib/agentVersions";
import cache from "#dynamic/lib/cache"; // not using regional here because we need this in the register message handler before we know where the client is
import { waitForClientRebuildIdle } from "@server/lib/rebuildClientAssociations";
import {
    ExitNodePingResult,
    selectBestExitNode,
    verifyExitNodeOrgAccess
} from "#dynamic/lib/exitNodes";
import { getUniqueSubnetForExitNode } from "@server/lib/exitNodes";
import { addPeer, deletePeer } from "../gerbil/peers";
import { getStalePeer } from "../gerbil/stalePeer";
import { formatEndpoint, getTunnelIpv6 } from "@server/lib/ip";
import { shouldUseJitMode } from "@server/lib/jitMode";
import { getJitOnlySiteIds } from "@server/lib/jitResources";
import { getClientLastHolePunch } from "@server/lib/holePunchAccumulator";
import { sendPoliciesToOlm } from "@server/lib/dnsBlocklist";

const HOLEPUNCH_STALE_CHAIN_THRESHOLD = 18;
const HOLEPUNCH_STALE_CHAIN_TTL_SECONDS = 1800;

function getHolePunchChainCounterKey(olmId: string, chainId: string): string {
    return `olm:register:stale_holepunch:${olmId}:${chainId}`;
}

export const handleOlmRegisterMessage: MessageHandler = async (context) => {
    logger.info("[handleOlmRegisterMessage] Handling register olm message");
    const { message, client: c, sendToClient } = context;
    const olm = c as Olm;

    const now = Math.floor(Date.now() / 1000);

    if (!olm) {
        logger.warn("[handleOlmRegisterMessage] Olm not found");
        return;
    }

    const {
        publicKey,
        relay,
        olmVersion,
        olmAgent,
        agentVersion,
        orgId,
        userToken,
        pingResults,
        fingerprint,
        postures,
        backwardsCompatible,
        chainId,
        disableJit
    } = message.data;

    // Olms that predate the flag never send it, so they keep JIT mode.
    const jitModeDisabled = disableJit === true;

    // Record the reported version before any early return: olm sends it on
    // the backwards compatible register too, so the dashboard shows the
    // version of the client that is connected now.
    const versionUpdate = getOlmVersionUpdate(olm, {
        olmVersion,
        olmAgent,
        agentVersion
    });
    if (versionUpdate) {
        await db
            .update(olms)
            .set(versionUpdate)
            .where(eq(olms.olmId, olm.olmId));
    }

    if (backwardsCompatible) {
        logger.debug(
            "[handleOlmRegisterMessage] Backwards compatible mode detected - not sending connect message and waiting for ping response."
        );
        return;
    }

    if (!olm.clientId) {
        logger.warn("[handleOlmRegisterMessage] Olm client ID not found");
        sendOlmError(OlmErrorCodes.CLIENT_ID_NOT_FOUND, olm.olmId);
        return;
    }

    logger.debug(
        "[handleOlmRegisterMessage] Handling fingerprint insertion for olm register...",
        {
            olmId: olm.olmId,
            fingerprint,
            postures
        }
    );

    const isUserDevice = olm.userId !== null && olm.userId !== undefined;

    if (isUserDevice) {
        await handleFingerprintInsertion(olm, fingerprint, postures);
    }

    if (olm.jitModeDisabled !== jitModeDisabled || olm.archived) {
        await db
            .update(olms)
            .set({
                jitModeDisabled,
                archived: false
            })
            .where(eq(olms.olmId, olm.olmId));
    }

    const [client] = await primaryDb // read from the primary so the public key and exit node are current
        .select()
        .from(clients)
        .where(eq(clients.clientId, olm.clientId))
        .limit(1);

    if (!client) {
        logger.warn("[handleOlmRegisterMessage] Client not found", {
            clientId: olm.clientId
        });
        sendOlmError(OlmErrorCodes.CLIENT_NOT_FOUND, olm.olmId);
        return;
    }

    if (client.blocked) {
        logger.debug(
            `[handleOlmRegisterMessage] Client ${client.clientId} is blocked. Ignoring register.`,
            { orgId: client.orgId, clientId: client.clientId }
        );
        sendOlmError(OlmErrorCodes.CLIENT_BLOCKED, olm.olmId);
        return;
    }

    if (client.approvalState == "pending") {
        logger.debug(
            `[handleOlmRegisterMessage] Client ${client.clientId} approval is pending. Ignoring register.`,
            { orgId: client.orgId, clientId: client.clientId }
        );
        sendOlmError(OlmErrorCodes.CLIENT_PENDING, olm.olmId);
        return;
    }

    const deviceModel = fingerprint?.deviceModel ?? null;
    const computedName = getUserDeviceName(deviceModel, client.name);
    if (computedName && computedName !== client.name) {
        await db
            .update(clients)
            .set({ name: computedName })
            .where(eq(clients.clientId, client.clientId));
    }
    if (computedName && computedName !== olm.name) {
        await db
            .update(olms)
            .set({ name: computedName })
            .where(eq(olms.olmId, olm.olmId));
    }

    const [org] = await db
        .select()
        .from(orgs)
        .where(eq(orgs.orgId, client.orgId))
        .limit(1);

    if (!org) {
        logger.warn("[handleOlmRegisterMessage] Org not found", {
            orgId: client.orgId,
            clientId: client.clientId
        });
        sendOlmError(OlmErrorCodes.ORG_NOT_FOUND, olm.olmId);
        return;
    }

    if (orgId) {
        if (!olm.userId) {
            logger.warn("[handleOlmRegisterMessage] Olm has no user ID", {
                orgId: client.orgId,
                clientId: client.clientId
            });
            sendOlmError(OlmErrorCodes.USER_ID_NOT_FOUND, olm.olmId);
            return;
        }

        const { session: userSession, user } =
            await validateSessionToken(userToken);
        if (!userSession || !user) {
            logger.warn(
                "[handleOlmRegisterMessage] Invalid user session for olm register",
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(OlmErrorCodes.INVALID_USER_SESSION, olm.olmId);
            return;
        }
        if (user.userId !== olm.userId) {
            logger.warn(
                "[handleOlmRegisterMessage] User ID mismatch for olm register",
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(OlmErrorCodes.USER_ID_MISMATCH, olm.olmId);
            return;
        }

        const sessionId = encodeHexLowerCase(
            sha256(new TextEncoder().encode(userToken))
        );

        const policyCheck = await checkOrgAccessPolicy({
            orgId: orgId,
            userId: olm.userId,
            sessionId // this is the user token passed in the message
        });

        logger.debug("[handleOlmRegisterMessage] Policy check result", {
            orgId: client.orgId,
            clientId: client.clientId,
            policyCheck
        });

        if (policyCheck.policies?.passwordAge?.compliant === false) {
            logger.warn(
                `[handleOlmRegisterMessage] Olm user ${olm.userId} has non-compliant password age for org ${orgId}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(
                OlmErrorCodes.ORG_ACCESS_POLICY_PASSWORD_EXPIRED,
                olm.olmId
            );
            return;
        } else if (
            policyCheck.policies?.maxSessionLength?.compliant === false
        ) {
            logger.warn(
                `[handleOlmRegisterMessage] Olm user ${olm.userId} has non-compliant session length for org ${orgId}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(
                OlmErrorCodes.ORG_ACCESS_POLICY_SESSION_EXPIRED,
                olm.olmId
            );
            return;
        } else if (policyCheck.policies?.requiredTwoFactor === false) {
            logger.warn(
                `[handleOlmRegisterMessage] Olm user ${olm.userId} does not have 2FA enabled for org ${orgId}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(
                OlmErrorCodes.ORG_ACCESS_POLICY_2FA_REQUIRED,
                olm.olmId
            );
            return;
        } else if (!policyCheck.allowed || policyCheck.error) {
            logger.warn(
                `[handleOlmRegisterMessage] Olm user ${olm.userId} does not pass access policies for org ${orgId}: ${policyCheck.error}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(OlmErrorCodes.ORG_ACCESS_POLICY_DENIED, olm.olmId);
            return;
        }
    }

    // Machine clients don't report posture, so they are exempt.
    if (isUserDevice) {
        const posture = await checkDevicePosture({
            orgId: client.orgId,
            fingerprint,
            postures
        });
        if (!posture.allowed) {
            logger.warn(
                `[handleOlmRegisterMessage] Device of user ${olm.userId} does not meet the posture requirements of org ${client.orgId}: ${posture.error.checks.map((c) => c.id).join(", ")}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(posture.error, olm.olmId);
            return;
        }
    }

    // Get all sites data
    const sitesCountResult = await db
        .select({ count: count() })
        .from(sites)
        .innerJoin(
            clientSitesAssociationsCache,
            eq(sites.siteId, clientSitesAssociationsCache.siteId)
        )
        .where(eq(clientSitesAssociationsCache.clientId, client.clientId));

    // Extract the count value from the result array
    const sitesCount =
        sitesCountResult.length > 0 ? sitesCountResult[0].count : 0;

    // Prepare an array to store site configurations
    logger.debug(
        `[handleOlmRegisterMessage] Found ${sitesCount} sites for client ${client.clientId}`,
        { orgId: client.orgId, clientId: client.clientId }
    );

    // THE JIT LIMIT IS THE MAX ON THE BUSINESS TIER
    // If we have too many sites we need to drop into fully JIT mode by not
    // sending any of the sites, unless the client asked us not to.
    const jitMode = shouldUseJitMode(sitesCount, org, jitModeDisabled);
    if (jitMode) {
        logger.info(
            `[handleOlmRegisterMessage] Too many sites (${sitesCount}), dropping into JIT mode`,
            { orgId: client.orgId, clientId: client.clientId }
        );
    } else if (
        jitModeDisabled &&
        build == "saas" &&
        sitesCount > org.settingsJitModeLimit
    ) {
        logger.info(
            `[handleOlmRegisterMessage] Client disabled JIT mode; sending all ${sitesCount} sites`,
            { orgId: client.orgId, clientId: client.clientId }
        );
    }

    logger.debug(
        `[handleOlmRegisterMessage] Olm client ID: ${client.clientId}, Public Key: ${publicKey}, Relay: ${relay}`,
        { orgId: client.orgId, clientId: client.clientId }
    );

    if (!publicKey) {
        logger.warn("[handleOlmRegisterMessage] Public key not provided", {
            orgId: client.orgId,
            clientId: client.clientId
        });
        return;
    }

    let exitNodeId: number | undefined;
    if (pingResults) {
        const bestPingResult = selectBestExitNode(
            pingResults as ExitNodePingResult[]
        );
        if (!bestPingResult) {
            logger.warn("No suitable exit node found based on ping results");
        }
        exitNodeId = bestPingResult?.exitNodeId;
    }

    let clientSubnet = client.exitNodeSubnet;
    let releaseSubnetLock: (() => Promise<void>) | null = null;
    if (
        exitNodeId &&
        (client.exitNodeId !== exitNodeId || !client.exitNodeSubnet)
    ) {
        const { exitNode, hasAccess } = await verifyExitNodeOrgAccess(
            exitNodeId,
            client.orgId
        );

        if (!exitNode) {
            logger.warn("[handleOlmRegisterMessage] Exit node not found", {
                orgId: client.orgId,
                clientId: client.clientId
            });
            return;
        }

        if (!hasAccess) {
            logger.warn(
                "[handleOlmRegisterMessage] Not authorized to use this exit node",
                { orgId: client.orgId, clientId: client.clientId }
            );
            return;
        }

        // TODO: IF WE DO NOT HAVE AN INFERENCE RESOURCE DO WE NEED TO BE HOLDING A SUBNET ON THE CLIENT?

        const { value: newSubnet, release } =
            await getUniqueSubnetForExitNode(exitNode);

        if (!newSubnet) {
            logger.error(
                `[handleOlmRegisterMessage] No available subnets found for exit node id ${exitNodeId} and client id ${client.clientId}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
            sendOlmError(OlmErrorCodes.NO_AVAILABLE_SUBNET, olm.olmId);
            return;
        }

        clientSubnet = newSubnet;
        releaseSubnetLock = release;
    }

    if (
        client.pubKey !== publicKey ||
        client.archived ||
        client.exitNodeId !== exitNodeId ||
        client.exitNodeSubnet !== clientSubnet
    ) {
        logger.info(
            "[handleOlmRegisterMessage] Public key mismatch. Updating public key and clearing session info...",
            { orgId: client.orgId, clientId: client.clientId }
        );
        try {
            // Update the client's public key
            await db
                .update(clients)
                .set({
                    pubKey: publicKey,
                    archived: false,
                    exitNodeId: exitNodeId, // this can be undefined if no exit node was selected, which is fine just means we cant talk to the node or connect to it
                    exitNodeSubnet: clientSubnet
                })
                .where(eq(clients.clientId, client.clientId));
        } finally {
            // only release once the subnet is persisted so no other node can pick it
            await releaseSubnetLock?.();
        }

        // set isRelay to false for all of the client's sites to reset the connection metadata
        await db
            .update(clientSitesAssociationsCache)
            .set({
                isRelayed: relay == true,
                isJitMode: jitMode
            })
            .where(
                and(
                    eq(clientSitesAssociationsCache.clientId, client.clientId),
                    or(
                        ne(
                            clientSitesAssociationsCache.isRelayed,
                            relay == true
                        ),
                        ne(clientSitesAssociationsCache.isJitMode, jitMode)
                    )
                )
            );
    }

    // safety net in case a subnet was locked but the update above was skipped (release is idempotent)
    await releaseSubnetLock?.();

    if (!jitMode) {
        // Sites the client only reaches through JIT private resources stay
        // JIT: they go out in JIT form and connect on first use. Every other
        // site is connected now.
        const jitOnlySiteIds = Array.from(
            await getJitOnlySiteIds(client.clientId)
        );

        // getOlmToken marks every association JIT when the client is over the
        // limit, before it knows this client disabled JIT mode. The update
        // above only runs when the key or exit node changed, so clear those
        // rows here: holepunch updates skip sites still marked JIT.
        await db
            .update(clientSitesAssociationsCache)
            .set({ isJitMode: false })
            .where(
                and(
                    eq(clientSitesAssociationsCache.clientId, client.clientId),
                    eq(clientSitesAssociationsCache.isJitMode, true),
                    jitOnlySiteIds.length > 0
                        ? notInArray(
                              clientSitesAssociationsCache.siteId,
                              jitOnlySiteIds
                          )
                        : undefined
                )
            );

        if (jitOnlySiteIds.length > 0) {
            await db
                .update(clientSitesAssociationsCache)
                .set({ isJitMode: true })
                .where(
                    and(
                        eq(
                            clientSitesAssociationsCache.clientId,
                            client.clientId
                        ),
                        eq(clientSitesAssociationsCache.isJitMode, false),
                        inArray(
                            clientSitesAssociationsCache.siteId,
                            jitOnlySiteIds
                        )
                    )
                );
        }
    }

    // client is the row from before this register. Remove its peer when the
    // key changed or it moved to another exit node. No exit node picked means
    // the row keeps the old one.
    const stalePeer = getStalePeer(
        { exitNodeId: client.exitNodeId, pubKey: client.pubKey },
        { exitNodeId: exitNodeId ?? client.exitNodeId, pubKey: publicKey }
    );
    if (stalePeer) {
        logger.info(
            `[handleOlmRegisterMessage] Client moved or changed key. Deleting old peer from exit node ${stalePeer.exitNodeId}...`,
            { orgId: client.orgId, clientId: client.clientId }
        );
        try {
            await deletePeer(stalePeer.exitNodeId, stalePeer.publicKey);
        } catch (error) {
            logger.error(
                `[handleOlmRegisterMessage] Failed to delete old peer from exit node ${stalePeer.exitNodeId}: ${error}`,
                { orgId: client.orgId, clientId: client.clientId }
            );
        }
    }

    if (clientSubnet && exitNodeId) {
        try {
            // add the peer to the exit node so it can connect
            await addPeer(exitNodeId, {
                publicKey: publicKey,
                allowedIps: [clientSubnet],
                bandwidthLimit: null
            });
        } catch (error) {
            logger.error(`Failed to add peer to exit node: ${error}`);
        }
    }

    let staleHolePunchChainCount: number | undefined;
    const hasChainId =
        chainId !== undefined && chainId !== null && String(chainId) !== "";

    if (hasChainId) {
        const cacheKey = getHolePunchChainCounterKey(
            olm.olmId,
            String(chainId)
        );
        const existingCount = (await cache.get<number>(cacheKey)) ?? 0;
        staleHolePunchChainCount = existingCount + 1;
        await cache.set(
            cacheKey,
            staleHolePunchChainCount,
            HOLEPUNCH_STALE_CHAIN_TTL_SECONDS
        );
    }

    // this prevents us from accepting a register from an olm that has not hole punched yet.
    // the olm will pump the register so we can keep checking
    // TODO: I still think there is a better way to do this rather than locking it out here but ???
    // Hole punch times are kept in the cache and written to the database in
    // batches, so the column alone can be up to a flush interval old.
    const lastHolePunch = await getClientLastHolePunch(
        client.clientId,
        client.lastHolePunch
    );
    if (now - (lastHolePunch || 0) > 12 && sitesCount > 0) {
        if (build != "saas") {
            logger.warn(
                `[handleOlmRegisterMessage] Client last hole punch is too old and we have sites to send; skipping this register. The client is failing to hole punch and identify its network address with the server. Can the client reach the server on its relay UDP port?`,
                { orgId: client.orgId, clientId: client.clientId }
            );
        }

        if (!hasChainId) {
            logger.debug(
                "[handleOlmRegisterMessage] Skipping HOLEPUNCH_MISSING because chainId is missing",
                {
                    orgId: client.orgId,
                    clientId: client.clientId,
                    olmId: olm.olmId
                }
            );
            return;
        }

        if (staleHolePunchChainCount === HOLEPUNCH_STALE_CHAIN_THRESHOLD) {
            sendOlmError(OlmErrorCodes.HOLEPUNCH_MISSING, olm.olmId);
        } else {
            logger.debug(
                "[handleOlmRegisterMessage] Suppressing HOLEPUNCH_MISSING until chain threshold is met",
                {
                    orgId: client.orgId,
                    clientId: client.clientId,
                    olmId: olm.olmId,
                    chainId,
                    staleHolePunchChainCount,
                    threshold: HOLEPUNCH_STALE_CHAIN_THRESHOLD
                }
            );
        }
        return;
    }

    let exitNode: ExitNode | null = null;
    if (exitNodeId) {
        [exitNode] = await db
            .select()
            .from(exitNodes)
            .where(eq(exitNodes.exitNodeId, exitNodeId))
            .limit(1);
    }

    // Send the DNS blocklist for this user's roles. It is a separate message and
    // is not awaited, so it never delays the connect message; olm holds on to it
    // until its DNS proxy is up.
    // olm was loaded when the websocket connected, before the version update
    // above, so after a client upgrade its version is stale. Use the version the
    // client just reported for the support check.
    void sendPoliciesToOlm(olmVersion ? { ...olm, version: olmVersion } : olm);

    // The connect message below carries the full config, so the first ping of
    // this connection doesn't need to sync it again.
    await clearSyncPending(olm.olmId);

    // NOTE: its important that the client here is the old client and the public key is the new key
    await waitForClientRebuildIdle(olm.clientId);

    const { siteConfigurations, exitNodeAliases } =
        await buildSiteConfigurationForOlmClient(
            client,
            publicKey,
            relay,
            jitMode
        );

    // logger.info(
    //     `ExitNode Aliases: ${exitNodeAliases}`
    // );

    // Return connect message with all site configurations
    return {
        message: {
            type: "olm/wg/connect",
            data: {
                sites: siteConfigurations,
                tunnelIP: client.subnet,
                // optional: olm without IPv6 support ignores it
                tunnelIPv6: getTunnelIpv6(client.subnet, org.ipv6Prefix),
                utilitySubnet: org.utilitySubnet,
                exitNode:
                    exitNode && clientSubnet
                        ? {
                              aliases: exitNodeAliases,
                              connect: exitNodeAliases.length > 0, // we do not need to connect to the exit node if we do not have inference resources and right now all site resources on the exit node have an alias
                              endpoint: formatEndpoint(
                                  exitNode.endpoint,
                                  exitNode.listenPort
                              ),
                              publicKey: exitNode.publicKey,
                              serverIP: exitNode.address.split("/")[0],
                              tunnelIP: `${clientSubnet.split("/")[0]}/${exitNode.address.split("/")[1]}` // we need to use the exit node's subnet mask here because the client will be using the exit node's subnet mask for its routing table so we can address it
                          }
                        : undefined,
                dnsConfig: buildOlmDnsConfig(),
                chainId: chainId
            }
        },
        options: {
            compress: canCompress(olm.version, "olm")
        },
        broadcast: false,
        excludeSender: false
    };
};

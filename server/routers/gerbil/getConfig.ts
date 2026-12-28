import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { sites, exitNodes, ExitNode, clients } from "@server/db";
import { db } from "@server/db";
import { eq, isNotNull, and, ne } from "drizzle-orm";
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
    GerbilRouterAuth,
    gerbilRouterAuthForGerbil
} from "@server/lib/exitNodes/gerbilRouter";

// Define Zod schema for request validation
const getConfigSchema = z.object({
    publicKey: z.string(),
    reachableAt: z.string().optional(),
    // Set by gerbil's periodic refresh: return only trustedUpstreams and
    // skip building the peer list, which scans every site and client on
    // the exit node.
    trustedUpstreamsOnly: z.boolean().optional()
});

export type GetConfigResponse = {
    listenPort: number;
    relayPort: number;
    ipAddress: string;
    peers: {
        publicKey: string | null;
        allowedIps: string[];
        // Per-peer tc rate (e.g. "10mbit"); absent means gerbil's default.
        bandwidthLimit?: string;
    }[];
    // Endpoints of the other gerbil exit nodes. Gerbil accepts PROXY protocol
    // headers from these when they forward SNI connections to it.
    trustedUpstreams: string[];
    // Lets the AI gateway on other nodes call this gerbil's /router/* over
    // TLS on its public SNI port (gerbil.ai_router_via_endpoint).
    routerAuth?: GerbilRouterAuth;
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

        const { publicKey, reachableAt, trustedUpstreamsOnly } =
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

        const configResponse = await generateGerbilConfig(exitNode);
        if (exitNode.type === "gerbil") {
            configResponse.routerAuth = gerbilRouterAuthForGerbil(
                config.getRawConfig().server.secret!,
                exitNode.exitNodeId
            );
        }

        logger.debug("Sending config: ", {
            ...configResponse,
            routerAuth: configResponse.routerAuth ? "<redacted>" : undefined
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

export async function generateGerbilConfig(exitNode: ExitNode) {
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

    const sitePeers = await Promise.all(
        sitesRes.map(async (site) => {
            if (site.type === "wireguard") {
                return {
                    publicKey: site.pubKey,
                    allowedIps: await getAllowedIps(site.siteId),
                    bandwidthLimit: site.bandwidthLimit ?? undefined
                };
            } else if (site.type === "newt") {
                return {
                    publicKey: site.pubKey,
                    allowedIps: [site.exitNodeSubnet!],
                    bandwidthLimit: site.bandwidthLimit ?? undefined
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
            allowedIps: [client.exitNodeSubnet!]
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

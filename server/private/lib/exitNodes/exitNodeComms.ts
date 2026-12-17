/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { db, ExitNode, remoteExitNodes } from "@server/db";
import { eq } from "drizzle-orm";
import { sendToClient } from "#private/routers/ws";
import privateConfig from "#private/lib/config";
import config from "@server/lib/config";
import { redisManager } from "#private/lib/redis";
import {
    describeGerbilError,
    logGerbilError,
    requestGerbil
} from "#private/lib/exitNodes/gerbilHttp";
import { relayToExitNode } from "#private/lib/exitNodes/gerbilRelay";
import { getRedisRelayName } from "@server/lib/exitNodes/relayAddress";

interface ExitNodeRequest {
    remoteType?: string;
    localPath: string;
    method?: "POST" | "DELETE" | "GET" | "PUT";
    data?: any;
    queryParams?: Record<string, string>;
}

/**
 * Sends a request to an exit node, handling both remote and local exit nodes
 * @param exitNode The exit node to send the request to
 * @param request The request configuration
 * @returns Promise<any> Response data for local nodes, undefined for remote nodes
 */
export async function sendToExitNode(
    exitNode: ExitNode,
    request: ExitNodeRequest
): Promise<any> {
    if (exitNode.type === "remoteExitNode" && request.remoteType) {
        const [remoteExitNode] = await db
            .select()
            .from(remoteExitNodes)
            .where(eq(remoteExitNodes.exitNodeId, exitNode.exitNodeId))
            .limit(1);

        if (!remoteExitNode) {
            throw new Error(
                `Remote exit node with ID ${exitNode.exitNodeId} not found`
            );
        }

        return sendToClient(
            remoteExitNode.remoteExitNodeId,
            {
                type: request.remoteType,
                data: request.data
            },
            { incrementConfigVersion: true }
        );
    }

    const method = request.method || "POST";
    const localExitNodeName = config.getRawConfig().gerbil.exit_node_name;
    const relayName = getRedisRelayName(exitNode.reachableAt);
    const isLocalExitNode =
        exitNode.name == localExitNodeName ||
        (relayName !== null && relayName === localExitNodeName);

    // reachableAt "redis://<name>": the gerbil is only reachable from the
    // pangolin next to it, so hand the request to that pangolin over redis.
    // If that pangolin is us, skip the round trip and call it directly below.
    if (relayName && !isLocalExitNode) {
        if (!redisManager.isRedisEnabled()) {
            throw new Error(
                `Exit node with ID ${exitNode.exitNodeId} is reachable at ${exitNode.reachableAt}, which needs Redis enabled`
            );
        }
        try {
            return await relayToExitNode(relayName, request);
        } catch (error) {
            logGerbilError(
                exitNode.exitNodeId,
                `Relayed ${method} ${request.localPath} to exit node ${exitNode.exitNodeId} at ${exitNode.reachableAt} failed: ${error instanceof Error ? error.message : error}`
            );
            return;
        }
    }

    let hostname = exitNode.reachableAt;
    if (isLocalExitNode) {
        hostname =
            privateConfig.getRawPrivateConfig().gerbil
                .local_exit_node_reachable_at;
    }

    if (!hostname) {
        throw new Error(
            `Exit node with ID ${exitNode.exitNodeId} is not reachable`
        );
    }

    try {
        return await requestGerbil(hostname, request);
    } catch (error) {
        logGerbilError(
            exitNode.exitNodeId,
            describeGerbilError(error, method, hostname)
        );
    }
}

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

import { randomUUID } from "crypto";
import logger from "@server/logger";
import config from "@server/lib/config";
import privateConfig from "#private/lib/config";
import { redisManager } from "#private/lib/redis";
import {
    GERBIL_REQUEST_TIMEOUT_MS,
    describeGerbilError,
    requestGerbil,
    type GerbilHttpRequest
} from "#private/lib/exitNodes/gerbilHttp";

/**
 * Relays gerbil HTTP requests over Redis pub/sub for exit nodes whose
 * reachableAt is "redis://<name>".
 *
 * The Pangolin with gerbil.exit_node_name <name> listens on
 * gerbil:relay:request:<name>, calls its gerbil at
 * local_exit_node_reachable_at, and publishes the result to the sender's own
 * response channel. Run one Pangolin per name: each one subscribed would call
 * the gerbil.
 *
 * The listener also keeps gerbil:relay:listener:<name> alive, so a sender can
 * fail at once when nobody is listening instead of waiting out the timeout.
 * PUBLISH's receiver count can't be used for that: with replicas configured,
 * subscribers sit on a replica and the primary counts 0.
 *
 * Pub/sub drops a message whose subscriber is away, so a request that fails in
 * the relay itself is sent once more. The first attempt may still have reached
 * gerbil, so everything relayed here has to be safe to repeat.
 */

const REQUEST_CHANNEL_PREFIX = "gerbil:relay:request:";
const RESPONSE_CHANNEL_PREFIX = "gerbil:relay:response:";
const LISTENER_KEY_PREFIX = "gerbil:relay:listener:";

// The listener's own call to gerbil can take up to GERBIL_REQUEST_TIMEOUT_MS,
// plus two pub/sub hops
const RELAY_RESPONSE_TIMEOUT_MS = GERBIL_REQUEST_TIMEOUT_MS + 5000;

const LISTENER_HEARTBEAT_MS = 10_000;
const LISTENER_TTL_SECONDS = 30;
const LISTENER_RETRY_MS = 30_000;

const RELAY_ATTEMPTS = 2;
const RELAY_RETRY_DELAY_MS = 1000;

type RelayRequest = GerbilHttpRequest & {
    requestId: string;
    replyTo: string;
};

type RelayResponse =
    | { requestId: string; ok: true; data: any }
    | { requestId: string; ok: false; error: string };

// The relay failed, as opposed to gerbil answering with an error
class RelayTransportError extends Error {}

const instanceId = randomUUID();
const responseChannel = `${RESPONSE_CHANNEL_PREFIX}${instanceId}`;

const pending = new Map<
    string,
    {
        resolve: (data: any) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
    }
>();

let responseSubscription: Promise<boolean> | null = null;

function handleResponse(_channel: string, message: string): void {
    let response: RelayResponse;
    try {
        response = JSON.parse(message);
    } catch {
        logger.warn("Ignoring malformed gerbil relay response");
        return;
    }

    const waiter = pending.get(response.requestId);
    if (!waiter) {
        // already timed out
        return;
    }
    pending.delete(response.requestId);
    clearTimeout(waiter.timer);

    if (response.ok) {
        waiter.resolve(response.data);
    } else {
        waiter.reject(new Error(response.error));
    }
}

function ensureResponseSubscription(): Promise<boolean> {
    if (!responseSubscription) {
        responseSubscription = redisManager
            .subscribe(responseChannel, handleResponse)
            .then((ok) => {
                if (!ok) {
                    // let the next request try again
                    responseSubscription = null;
                }
                return ok;
            });
    }
    return responseSubscription;
}

async function attemptRelay(
    name: string,
    request: GerbilHttpRequest
): Promise<any> {
    const listener = await redisManager.get(`${LISTENER_KEY_PREFIX}${name}`);
    if (!listener) {
        throw new RelayTransportError(
            `No Pangolin is listening for redis://${name}. The Pangolin next to this gerbil needs gerbil.exit_node_name set to "${name}" and Redis enabled.`
        );
    }

    if (!(await ensureResponseSubscription())) {
        throw new RelayTransportError(
            "Could not subscribe to the gerbil relay response channel"
        );
    }

    const requestId = randomUUID();
    const message: RelayRequest = {
        requestId,
        replyTo: responseChannel,
        localPath: request.localPath,
        method: request.method,
        data: request.data,
        queryParams: request.queryParams
    };

    // register before publishing: the answer can come back before publish()
    // resolves
    const result = new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(requestId);
            reject(
                new RelayTransportError(
                    `No relayed response from redis://${name} within ${RELAY_RESPONSE_TIMEOUT_MS}ms`
                )
            );
        }, RELAY_RESPONSE_TIMEOUT_MS);
        pending.set(requestId, { resolve, reject, timer });
    });

    const published = await redisManager.publish(
        `${REQUEST_CHANNEL_PREFIX}${name}`,
        JSON.stringify(message)
    );
    if (!published) {
        const waiter = pending.get(requestId);
        if (waiter) {
            clearTimeout(waiter.timer);
            pending.delete(requestId);
        }
        throw new RelayTransportError(
            `Failed to publish gerbil relay request for redis://${name}`
        );
    }

    return result;
}

/**
 * Sends a request to the gerbil behind "redis://<name>" through the Pangolin
 * running next to it. Resolves with gerbil's response body. A relay failure
 * (nobody listening for <name>, publish failed, no response) is retried once;
 * an error from gerbil is not. Throws the last error.
 */
export async function relayToExitNode(
    name: string,
    request: GerbilHttpRequest
): Promise<any> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await attemptRelay(name, request);
        } catch (error) {
            if (
                !(error instanceof RelayTransportError) ||
                attempt >= RELAY_ATTEMPTS
            ) {
                throw error;
            }
            logger.warn(
                `${error.message} (retrying in ${RELAY_RETRY_DELAY_MS}ms)`
            );
            await new Promise((resolve) =>
                setTimeout(resolve, RELAY_RETRY_DELAY_MS)
            );
        }
    }
}

async function handleRelayedRequest(message: string): Promise<void> {
    let request: RelayRequest;
    try {
        request = JSON.parse(message);
    } catch {
        logger.warn("Ignoring malformed gerbil relay request");
        return;
    }

    if (
        typeof request.requestId !== "string" ||
        typeof request.localPath !== "string" ||
        typeof request.replyTo !== "string" ||
        !request.replyTo.startsWith(RESPONSE_CHANNEL_PREFIX)
    ) {
        logger.warn("Ignoring invalid gerbil relay request");
        return;
    }

    const hostname =
        privateConfig.getRawPrivateConfig().gerbil.local_exit_node_reachable_at;
    const method = request.method || "POST";

    let response: RelayResponse;
    try {
        const data = await requestGerbil(hostname, request);
        response = { requestId: request.requestId, ok: true, data };
    } catch (error) {
        const errorMessage = describeGerbilError(error, method, hostname);
        // the sender logs it too, at the level that fits
        logger.warn(`${errorMessage} (relayed request)`);
        response = {
            requestId: request.requestId,
            ok: false,
            error: errorMessage
        };
    }

    const published = await redisManager.publish(
        request.replyTo,
        JSON.stringify(response)
    );
    if (!published) {
        logger.warn(
            `Failed to publish gerbil relay response for request ${request.requestId}`
        );
    }
}

let listenerStarted = false;

/**
 * Listens for relayed requests for redis://<gerbil.exit_node_name>. Does
 * nothing without Redis or exit_node_name, since then this Pangolin can't
 * know which gerbil is next to it.
 */
export async function startGerbilRelayListener(): Promise<void> {
    if (listenerStarted) return;
    if (!redisManager.isRedisEnabled()) return;
    const name = config.getRawConfig().gerbil.exit_node_name;
    if (!name) return;

    const channel = `${REQUEST_CHANNEL_PREFIX}${name}`;
    const ok = await redisManager.subscribe(channel, (_channel, message) => {
        handleRelayedRequest(message).catch((error) =>
            logger.error(`Gerbil relay request failed: ${error}`)
        );
    });

    if (!ok) {
        logger.warn(
            `Gerbil relay listener: could not subscribe to ${channel}, retrying in ${LISTENER_RETRY_MS / 1000}s`
        );
        setTimeout(() => {
            startGerbilRelayListener().catch((error) =>
                logger.error(`Gerbil relay listener failed to start: ${error}`)
            );
        }, LISTENER_RETRY_MS).unref();
        return;
    }

    listenerStarted = true;

    const listenerKey = `${LISTENER_KEY_PREFIX}${name}`;
    const heartbeat = () =>
        redisManager
            .set(listenerKey, instanceId, LISTENER_TTL_SECONDS)
            .catch((error) =>
                logger.warn(`Gerbil relay listener heartbeat failed: ${error}`)
            );
    await heartbeat();
    setInterval(heartbeat, LISTENER_HEARTBEAT_MS).unref();

    logger.info(`Listening for relayed gerbil requests for redis://${name}`);
}

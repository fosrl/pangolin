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

import type Redis from "ioredis";

export type KeepAliveOptions = {
    // used in the log line when a connection is dropped
    name: string;
    log: { warn(message: string): void };
    intervalMs?: number;
    timeoutMs?: number;
};

/**
 * PINGs a connection every intervalMs and drops it when a PING goes
 * unanswered for timeoutMs, so ioredis reconnects (and resubscribes) at once.
 * Commands still waiting are resent on the new connection.
 *
 * A connection whose path dies without a reset otherwise sits until the
 * kernel gives up: about 100s for one with commands in flight, and for an
 * idle subscriber, which sends nothing, until the server side times out. On
 * a remote pop that happens whenever its WireGuard tunnel moves to the
 * region's other server pod, and the dead subscriber stops relayed gerbil
 * requests and cross-node websocket messages from arriving.
 *
 * PING is allowed on a connection in subscriber mode. Returns the timer, for
 * clearInterval on shutdown.
 */
export function keepConnectionAlive(
    client: Redis,
    { name, log, intervalMs = 5000, timeoutMs = 5000 }: KeepAliveOptions
): NodeJS.Timeout {
    let pingInFlight = false;
    const timer = setInterval(() => {
        if (pingInFlight || client.status !== "ready") return;
        pingInFlight = true;
        const deadline = setTimeout(() => {
            log.warn(
                `${name}: no reply to PING within ${timeoutMs}ms, reconnecting`
            );
            client.disconnect(true);
        }, timeoutMs);
        client
            .ping()
            .catch(() => {
                // a failed PING already shows up as a connection error
            })
            .finally(() => {
                clearTimeout(deadline);
                pingInFlight = false;
            });
    }, intervalMs);
    timer.unref();
    return timer;
}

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

import logger from "@server/logger";
import { redisManager } from "#private/lib/redis";
import type { VerifySessionCacheScope } from "@server/lib/verifySessionCache";

/**
 * Sends verify session cache invalidations to every node through the central
 * Redis, so a change made on any server reaches the exit nodes in every
 * region, remote pops included. Without Redis there is one process, and
 * invalidateVerifySessionCache has already dropped its entries.
 */

const CHANNEL = "verify-session-cache:invalidate";
const SUBSCRIBE_RETRY_MS = 5000;

export async function publishVerifySessionCacheInvalidation(
    scope: VerifySessionCacheScope
): Promise<void> {
    if (!redisManager.isRedisEnabled()) {
        return;
    }
    const ok = await redisManager.publish(CHANNEL, JSON.stringify(scope));
    if (!ok) {
        logger.warn(
            `Failed to publish verify session cache invalidation for ${JSON.stringify(scope)}; other nodes drop the entries when they expire`
        );
    }
}

export function parseScope(message: string): VerifySessionCacheScope | null {
    let value: unknown;
    try {
        value = JSON.parse(message);
    } catch {
        return null;
    }
    if (!value || typeof value !== "object") {
        return null;
    }
    const v = value as Record<string, unknown>;
    if (v.all === true) return { all: true };
    if (typeof v.orgId === "string") return { orgId: v.orgId };
    if (typeof v.resourceId === "number") return { resourceId: v.resourceId };
    if (typeof v.sessionId === "string") return { sessionId: v.sessionId };
    if (typeof v.userSessionId === "string") {
        return { userSessionId: v.userSessionId };
    }
    if (typeof v.userId === "string") return { userId: v.userId };
    return null;
}

export function subscribeVerifySessionCacheInvalidations(
    handler: (scope: VerifySessionCacheScope) => void
): void {
    if (!redisManager.isRedisEnabled()) {
        return;
    }

    const callback = (_channel: string, message: string) => {
        const scope = parseScope(message);
        if (!scope) {
            logger.warn(
                `Ignoring malformed verify session cache invalidation: ${message}`
            );
            return;
        }
        handler(scope);
    };

    // Retried until it sticks: a subscribe can fail while Redis is
    // unavailable, and redisManager re-subscribes the channel after a
    // reconnect once the callback is registered.
    const attempt = async () => {
        const ok = await redisManager
            .subscribe(CHANNEL, callback)
            .catch(() => false);
        if (!ok) {
            setTimeout(() => void attempt(), SUBSCRIBE_RETRY_MS).unref();
        }
    };
    void attempt();
}

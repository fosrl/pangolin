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

import { build } from "@server/build";
import privateConfig from "#private/lib/config";
import logger from "@server/logger";
import {
    sendTestEvent,
    signTestEventRequest,
    TEST_EVENT_PATH,
    TEST_EVENT_SIGNATURE_HEADER,
    TestEventResult
} from "./testEvent";

/** Longer than the HTTP provider's own 30 s timeout plus its 429 retries */
const STREAMER_TIMEOUT_MS = 75_000;

/**
 * Sends a test event for a destination config. On SaaS the event goes out
 * from the standalone log streamer container (same egress and outbound
 * policy as real events); elsewhere this server streams events itself.
 */
export async function requestTestEvent(
    orgId: string,
    type: string,
    rawConfig: string
): Promise<TestEventResult> {
    if (build !== "saas") {
        return sendTestEvent(orgId, type, rawConfig);
    }

    const base = privateConfig.getRawPrivateConfig().log_streamer.reachable_at;
    const { body, signature } = signTestEventRequest({
        orgId,
        type,
        config: rawConfig
    });

    const res = await fetch(new URL(TEST_EVENT_PATH, base), {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            [TEST_EVENT_SIGNATURE_HEADER]: signature
        },
        body,
        signal: AbortSignal.timeout(STREAMER_TIMEOUT_MS)
    });

    if (!res.ok) {
        logger.error(
            `requestTestEvent: log streamer at ${base} answered ${res.status}`
        );
        throw new Error(`Log streamer returned ${res.status}`);
    }

    return (await res.json()) as TestEventResult;
}

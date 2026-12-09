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

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import config from "@server/lib/config";
import logger from "@server/logger";
import { LogEvent } from "./types";
import { createLogDestinationProvider } from "./providerFactory";

/** A signed test request older than this is refused by the streamer. */
const MAX_REQUEST_AGE_MS = 60_000;

export const TEST_EVENT_PATH = "/test-event";
export const TEST_EVENT_SIGNATURE_HEADER = "x-pangolin-signature";

export type TestEventResult = {
    success: boolean;
    error?: string;
};

export const testEventRequestSchema = z.strictObject({
    orgId: z.string().nonempty(),
    type: z.string().nonempty(),
    config: z.string().nonempty(),
    // epoch ms when the request was signed
    issuedAt: z.number().int()
});

export type TestEventRequest = z.infer<typeof testEventRequestSchema>;

/**
 * A synthetic action log event. It has the same shape as a real action log
 * row so body templates that reference row fields render, plus `test: true`
 * so receivers can tell it apart.
 */
export function buildTestEvent(orgId: string): LogEvent {
    const timestamp = Math.floor(Date.now() / 1000);
    return {
        id: 0,
        logType: "action",
        orgId,
        timestamp,
        data: {
            id: 0,
            timestamp,
            orgId,
            actorType: "system",
            actor: "Pangolin",
            actorId: "pangolin",
            action: "testEventStreamingDestination",
            metadata: JSON.stringify({
                message: "This is a test event from Pangolin"
            }),
            test: true
        }
    };
}

/**
 * Sends one test event to a destination built from an unsaved config, so the
 * dashboard can check a destination before (or after) saving it. Errors are
 * returned, not thrown: endpoints and credentials belong to the customer, so
 * a failure here is the expected answer to "does this work?".
 */
export async function sendTestEvent(
    orgId: string,
    type: string,
    rawConfig: string
): Promise<TestEventResult> {
    let parsedConfig: unknown;
    try {
        parsedConfig = JSON.parse(rawConfig);
    } catch {
        return { success: false, error: "Invalid destination configuration" };
    }

    const provider = createLogDestinationProvider(type, parsedConfig);
    if (!provider) {
        return {
            success: false,
            error: `Unsupported destination type "${type}"`
        };
    }

    try {
        await provider.send([buildTestEvent(orgId)]);
        return { success: true };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.debug(
            `sendTestEvent: test event to ${type} destination for org ${orgId} failed: ${message}`
        );
        return { success: false, error: message };
    }
}

function sign(body: string): string {
    return createHmac("sha256", config.getRawConfig().server.secret!)
        .update(body)
        .digest("hex");
}

/** Serialises and signs a test request for the standalone log streamer. */
export function signTestEventRequest(
    request: Omit<TestEventRequest, "issuedAt">
): { body: string; signature: string } {
    const body = JSON.stringify({ ...request, issuedAt: Date.now() });
    return { body, signature: sign(body) };
}

/**
 * Checks the signature and age of a test request received by the log
 * streamer. Returns the parsed request, or null if it must be refused.
 */
export function verifyTestEventRequest(
    body: string,
    signature: string | undefined
): TestEventRequest | null {
    if (!signature) return null;

    const expected = Buffer.from(sign(body), "hex");
    const given = Buffer.from(signature, "hex");
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        return null;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return null;
    }

    const result = testEventRequestSchema.safeParse(parsed);
    if (!result.success) return null;

    if (Math.abs(Date.now() - result.data.issuedAt) > MAX_REQUEST_AGE_MS) {
        return null;
    }

    return result.data;
}

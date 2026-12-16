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

import privateConfig from "#private/lib/config";

// Instances without SMTP (exit nodes serving login pages) send email by
// asking the main server to do it through its integration API, the same way
// pops sends trial and usage notifications. The main server builds the email
// itself, so nothing but the recipient and the resource crosses the wire.

const RELAY_TIMEOUT_MS = 30_000;

export function isEmailRelayEnabled(): boolean {
    return !!privateConfig.getRawPrivateConfig().email_relay;
}

export async function relayResourceOtpEmail(
    resourceId: number,
    email: string
): Promise<void> {
    await callRelay(`/resource/${resourceId}/send-whitelist-otp`, { email });
}

async function callRelay(path: string, body: unknown): Promise<void> {
    const relay = privateConfig.getRawPrivateConfig().email_relay;
    if (!relay) {
        throw new Error("email_relay is not configured");
    }

    const url = `${relay.integration_api_url.replace(/\/+$/, "")}${path}`;

    const res = await fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${relay.api_key}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS)
    });

    if (!res.ok) {
        const errorText = await res.text().catch(() => "Unknown error");
        throw new Error(
            `Email relay to ${path} failed: ${res.status} ${res.statusText} - ${errorText}`
        );
    }
}

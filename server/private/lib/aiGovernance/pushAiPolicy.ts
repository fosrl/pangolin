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

import type { Olm } from "@server/db";
import { sendToClient } from "#private/routers/ws";
import cache from "#private/lib/cache";
import { supportsAiGovernance } from "@server/lib/clientVersionChecks";
import { resolveAiPolicyForOlm } from "./resolve";

// What each olm last received, so a push that would not change a device's
// policy is not sent. Same scheme as the DNS blocklist.
const SENT_VERSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const sentVersionKey = (olmId: string) => `olm:aiPolicy:version:${olmId}`;

/**
 * Sends an olm its AI app governance policy if it differs from what it last
 * received. Called through server/lib/olmPolicies.ts.
 */
export async function sendAiPolicy(
    olm: Olm,
    mode: "register" | "push"
): Promise<void> {
    if (!supportsAiGovernance(olm.version)) return;

    const resolved = await resolveAiPolicyForOlm(olm);
    const key = sentVersionKey(olm.olmId);

    if (mode === "register") {
        // A fresh connection governs nothing until told otherwise.
        if (resolved.version === "") {
            await cache.set(key, "", SENT_VERSION_TTL_SECONDS);
            return;
        }
    } else {
        const last = await cache.get<string>(key);
        if (last !== undefined && last !== null && last === resolved.version) {
            return;
        }
    }

    const sent = await sendToClient(olm.olmId, {
        type: "olm/ai/policy",
        data: resolved
    });

    if (sent) {
        await cache.set(key, resolved.version, SENT_VERSION_TTL_SECONDS);
    } else {
        await cache.del(key);
    }
}

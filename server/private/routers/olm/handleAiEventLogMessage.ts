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

import { Olm, clients, db } from "@server/db";
import { MessageHandler } from "@server/routers/ws";
import { eq } from "drizzle-orm";
import logger from "@server/logger";
import { inflate } from "zlib";
import { promisify } from "util";
import { isAiAppId } from "@app/lib/aiAppCatalog";
import { AI_GOVERNANCE_LOG_ACTIONS } from "@server/routers/aiGovernance/types";
import {
    getAiGovernanceLogRetentionDays,
    logAiGovernanceEvents,
    type AiGovernanceLogRecord
} from "#private/lib/aiGovernance/logs";

const zlibInflate = promisify(inflate);

const MAX_ENTRIES_PER_BATCH = 5000;
const MAX_COUNT_PER_ENTRY = 10_000_000;
const MAX_RULES_PER_ENTRY = 50;

type EventEntry = {
    appId?: unknown;
    action?: unknown;
    rules?: unknown;
    host?: unknown;
    count?: unknown;
    firstSeen?: unknown;
};

function cleanHost(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const host = value.trim().toLowerCase();
    if (host.length === 0 || host.length > 253) return null;
    return /^[a-z0-9_.-]+$/.test(host) ? host : null;
}

function cleanRules(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((r): r is string => typeof r === "string")
        .map((r) => r.slice(0, 255))
        .slice(0, MAX_RULES_PER_ENTRY);
}

/**
 * olm/ai/eventlog: {compressed: base64(zlib(JSON EventEntry[]))}. Only app
 * ids, actions and rule names are reported; olm never sends matched text.
 */
export const handleAiEventLogMessage: MessageHandler = async (context) => {
    const { message, client } = context;
    const olm = client as Olm;

    if (!olm?.clientId) {
        logger.warn("AI event log received without an olm client");
        return;
    }
    if (typeof message.data?.compressed !== "string") {
        logger.warn("AI event log message missing compressed data");
        return;
    }

    const [clientRow] = await db
        .select({ orgId: clients.orgId })
        .from(clients)
        .where(eq(clients.clientId, olm.clientId))
        .limit(1);
    if (!clientRow) return;
    const orgId = clientRow.orgId;

    if ((await getAiGovernanceLogRetentionDays(orgId)) === 0) return;

    let entries: EventEntry[];
    try {
        const inflated = await zlibInflate(
            Buffer.from(message.data.compressed, "base64")
        );
        const parsed = JSON.parse(inflated.toString("utf-8"));
        if (!Array.isArray(parsed)) throw new Error("not an array");
        entries = parsed;
    } catch (error) {
        logger.error("Failed to decode AI event log data:", error);
        return;
    }

    const now = Math.floor(Date.now() / 1000);
    const records: AiGovernanceLogRecord[] = [];
    for (const entry of entries.slice(0, MAX_ENTRIES_PER_BATCH)) {
        const appId = typeof entry.appId === "string" ? entry.appId : "";
        const action = entry.action as string;
        const count = Number(entry.count);
        if (
            !isAiAppId(appId) ||
            !(AI_GOVERNANCE_LOG_ACTIONS as readonly string[]).includes(
                action
            ) ||
            !Number.isInteger(count) ||
            count < 1
        ) {
            continue;
        }

        let timestamp = Number(entry.firstSeen);
        if (
            !Number.isFinite(timestamp) ||
            timestamp > now ||
            timestamp < now - 24 * 60 * 60
        ) {
            timestamp = now;
        }

        const rules = cleanRules(entry.rules);
        records.push({
            orgId,
            clientId: olm.clientId,
            userId: olm.userId ?? null,
            appId,
            action,
            rules: rules.length > 0 ? JSON.stringify(rules) : null,
            host: cleanHost(entry.host),
            count: Math.min(count, MAX_COUNT_PER_ENTRY),
            timestamp: Math.floor(timestamp)
        });
    }

    if (records.length > 0) logAiGovernanceEvents(records);
};

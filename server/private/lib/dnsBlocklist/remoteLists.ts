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

// Custom DNS lists fetched from a URL (AdGuard, Pi-hole, hosts files and the
// other formats parse.ts reads). Each list is refetched about once a day; the
// fetched domains replace the list's domains and are pushed to the devices of
// roles that use it.

import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { db, dnsBlockLists } from "@server/db";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import config from "@server/lib/config";
import logger from "@server/logger";
import { lockManager } from "#private/lib/lock";
import {
    getOutboundPolicy,
    guardedLookup,
    OutboundUrlError
} from "@server/lib/outboundUrlGuard";
import { outboundHostBlockReason } from "@server/lib/outboundAddress";
import { listDomains, parseList } from "@server/lib/dnsBlocklist/parse";
import { pushPoliciesForRoles } from "@server/lib/dnsBlocklist";
import {
    DNS_REMOTE_LIST_MAX_BYTES,
    type DnsListType
} from "@server/routers/dnsBlocking/types";
import { getRoleIdsUsingList } from "#private/routers/dnsBlocking/util";
import {
    domainLimitError,
    getOrgListUsage,
    OrgListsBusyError,
    withOrgListsLock
} from "#private/lib/dnsBlocklist/orgLimits";

const REFRESH_INTERVAL_SECONDS = 24 * 60 * 60;
// After a failed fetch, try again sooner than a day.
const RETRY_INTERVAL_SECONDS = 60 * 60;
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
const USER_AGENT = "Pangolin-DNS-Lists/1.0";

export class RemoteListError extends Error {}

type FetchResult =
    | { notModified: true }
    | { notModified: false; text: string; etag: string | null };

/**
 * Downloads a list. Every hop of a redirect is checked against the outbound
 * URL policy, and the body (after decompression) is capped.
 */
export async function fetchRemoteListText(
    url: string,
    etag: string | null
): Promise<FetchResult> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await requestOnce(current, hop === 0 ? etag : null);
        if (res.kind === "redirect") {
            current = new URL(res.location, current).toString();
            continue;
        }
        return res.result;
    }
    throw new RemoteListError("Too many redirects");
}

type RequestOutcome =
    | { kind: "redirect"; location: string }
    | { kind: "done"; result: FetchResult };

function requestOnce(
    url: string,
    etag: string | null
): Promise<RequestOutcome> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return Promise.reject(new RemoteListError("Invalid URL"));
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return Promise.reject(
            new RemoteListError("Only http and https URLs are allowed")
        );
    }
    const policy = getOutboundPolicy();
    const hostReason = outboundHostBlockReason(parsed.hostname, policy);
    if (hostReason) {
        return Promise.reject(
            new RemoteListError(`URL not allowed: ${hostReason}`)
        );
    }

    const lib = parsed.protocol === "https:" ? https : http;
    const headers: Record<string, string> = {
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "gzip, deflate",
        Accept: "text/plain, */*"
    };
    if (etag) headers["If-None-Match"] = etag;

    return new Promise((resolve, reject) => {
        const req = lib.request(
            parsed,
            {
                method: "GET",
                headers,
                lookup: guardedLookup(policy),
                timeout: REQUEST_TIMEOUT_MS
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400 && status !== 304) {
                    res.resume();
                    const location = res.headers.location;
                    if (!location) {
                        reject(
                            new RemoteListError(
                                `HTTP ${status} without a location`
                            )
                        );
                        return;
                    }
                    resolve({ kind: "redirect", location });
                    return;
                }
                if (status === 304) {
                    res.resume();
                    resolve({ kind: "done", result: { notModified: true } });
                    return;
                }
                if (status < 200 || status >= 300) {
                    res.resume();
                    reject(new RemoteListError(`HTTP ${status}`));
                    return;
                }

                const declared = Number(res.headers["content-length"]);
                if (declared > DNS_REMOTE_LIST_MAX_BYTES) {
                    res.destroy();
                    reject(tooLarge());
                    return;
                }

                const encoding = String(
                    res.headers["content-encoding"] ?? ""
                ).toLowerCase();
                let body: NodeJS.ReadableStream = res;
                if (encoding === "gzip" || encoding === "x-gzip") {
                    body = res.pipe(zlib.createGunzip());
                } else if (encoding === "deflate") {
                    body = res.pipe(zlib.createInflate());
                }

                const chunks: Buffer[] = [];
                let size = 0;
                body.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > DNS_REMOTE_LIST_MAX_BYTES) {
                        res.destroy();
                        reject(tooLarge());
                        return;
                    }
                    chunks.push(chunk);
                });
                body.on("error", (err) => reject(err));
                body.on("end", () => {
                    const responseEtag = res.headers.etag;
                    resolve({
                        kind: "done",
                        result: {
                            notModified: false,
                            text: Buffer.concat(chunks).toString("utf-8"),
                            etag:
                                typeof responseEtag === "string" &&
                                responseEtag.length <= 255
                                    ? responseEtag
                                    : null
                        }
                    });
                });
            }
        );
        req.on("timeout", () =>
            req.destroy(new RemoteListError("Request timed out"))
        );
        req.on("error", (err) =>
            reject(
                err instanceof RemoteListError ||
                    err instanceof OutboundUrlError
                    ? err
                    : new RemoteListError(err.message)
            )
        );
        req.end();
    });
}

function tooLarge(): RemoteListError {
    const mb = Math.round(DNS_REMOTE_LIST_MAX_BYTES / 1024 / 1024);
    return new RemoteListError(`The list is larger than ${mb} MB`);
}

/** Domains and stats of a downloaded list, ready to store. */
export type ParsedRemoteList = {
    domains: string;
    count: number;
    skippedLines: number;
};

/**
 * Parses downloaded text for a list of the given type. Throws
 * RemoteListError when it has no usable domains or too many.
 */
export function parseRemoteListText(
    text: string,
    listType: DnsListType
): ParsedRemoteList {
    const parsed = parseList(text);
    const domains = listDomains(parsed, listType);
    if (domains.size === 0) {
        throw new RemoteListError("No valid domain names found at the URL");
    }
    const maxDomains = config.getRawConfig().dns_blocklists.max_list_domains;
    if (domains.size > maxDomains) {
        throw new RemoteListError(
            `The list has ${domains.size} domains; at most ${maxDomains} are allowed`
        );
    }
    return {
        domains: [...domains].sort().join("\n"),
        count: domains.size,
        skippedLines: parsed.skipped
    };
}

/** Downloads and parses a list for a new or changed URL. */
export async function loadRemoteList(
    url: string,
    listType: DnsListType
): Promise<ParsedRemoteList & { etag: string | null }> {
    const result = await fetchRemoteListText(url, null);
    if (result.notModified) {
        throw new RemoteListError("Unexpected 304 response");
    }
    return { ...parseRemoteListText(result.text, listType), etag: result.etag };
}

export type RefreshOutcome = "updated" | "unchanged" | "failed";

/**
 * Refetches one remote list and stores the result. A failure keeps the
 * domains from the last good fetch and records the error on the list.
 * Devices are only sent the list again when its domains changed.
 */
export async function refreshRemoteList(
    listId: number,
    options: { force?: boolean } = {}
): Promise<{ outcome: RefreshOutcome; error?: string }> {
    const lockKey = `dns-remote-list:${listId}`;
    const token = await lockManager.acquireLock(
        lockKey,
        REQUEST_TIMEOUT_MS * (MAX_REDIRECTS + 2),
        1
    );
    if (!token) {
        // Another instance (or request) is refreshing it right now.
        return { outcome: "unchanged" };
    }

    try {
        const [list] = await db
            .select()
            .from(dnsBlockLists)
            .where(eq(dnsBlockLists.dnsBlockListId, listId))
            .limit(1);
        if (!list || !list.sourceUrl) return { outcome: "unchanged" };

        const now = Math.floor(Date.now() / 1000);
        if (
            !options.force &&
            !isDue(list.lastFetchedAt, list.lastFetchError, now)
        ) {
            return { outcome: "unchanged" };
        }

        // Keeps the domains from the last good fetch.
        const fail = async (message: string) => {
            await db
                .update(dnsBlockLists)
                .set({ lastFetchedAt: now, lastFetchError: message })
                .where(eq(dnsBlockLists.dnsBlockListId, listId));
            logger.warn(
                `Failed to refresh DNS list ${listId} from ${list.sourceUrl}: ${message}`
            );
            return { outcome: "failed" as const, error: message };
        };

        let parsed: ParsedRemoteList | null = null;
        let etag = list.etag;
        try {
            // A forced refresh ignores the ETag, so a list whose stored
            // domains came from an older parser gets reparsed.
            const result = await fetchRemoteListText(
                list.sourceUrl,
                options.force ? null : list.etag
            );
            if (!result.notModified) {
                parsed = parseRemoteListText(
                    result.text,
                    list.listType as DnsListType
                );
                etag = result.etag;
            }
        } catch (error: any) {
            return fail(String(error?.message ?? error).slice(0, 1000));
        }

        const fetched = parsed;
        const changed = fetched !== null && fetched.domains !== list.domains;
        // Returns why the fetched domains can't be stored, or null once they
        // are.
        const store = async (): Promise<string | null> => {
            if (fetched) {
                const others = await getOrgListUsage(list.orgId, listId);
                const limitError = domainLimitError(
                    others.domains,
                    list.domainCount,
                    fetched.count
                );
                if (limitError) return limitError;
            }
            await db
                .update(dnsBlockLists)
                .set({
                    lastFetchedAt: now,
                    lastFetchError: null,
                    etag,
                    ...(fetched
                        ? {
                              domains: fetched.domains,
                              domainCount: fetched.count,
                              skippedLines: fetched.skippedLines
                          }
                        : {}),
                    // updatedAt is part of the list's cache key, so only move
                    // it when the domains did.
                    ...(changed ? { updatedAt: now } : {})
                })
                .where(eq(dnsBlockLists.dnsBlockListId, listId));
            return null;
        };

        let limitError: string | null;
        try {
            // Only a list that may grow needs the org's limits checked.
            limitError = fetched
                ? await withOrgListsLock(list.orgId, store)
                : await store();
        } catch (error) {
            if (!(error instanceof OrgListsBusyError)) throw error;
            // Not recorded on the list: lastFetchedAt stays, so the next
            // check (within CHECK_INTERVAL_MS) tries again.
            logger.warn(`DNS list ${listId} not refreshed: ${error.message}`);
            return { outcome: "failed", error: error.message };
        }
        if (limitError) return fail(limitError);

        if (changed) {
            const roleIds = await getRoleIdsUsingList(listId);
            await pushPoliciesForRoles(list.orgId, roleIds);
            logger.info(
                `Refreshed DNS list ${listId}: ${fetched!.count} domains`
            );
            return { outcome: "updated" };
        }
        return { outcome: "unchanged" };
    } finally {
        await lockManager.releaseLock(lockKey, token);
    }
}

function isDue(
    lastFetchedAt: number | null,
    lastFetchError: string | null,
    now: number
): boolean {
    if (lastFetchedAt === null) return true;
    const interval = lastFetchError
        ? RETRY_INTERVAL_SECONDS
        : REFRESH_INTERVAL_SECONDS;
    return now - lastFetchedAt >= interval;
}

async function refreshDueLists(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const due = await db
        .select({ dnsBlockListId: dnsBlockLists.dnsBlockListId })
        .from(dnsBlockLists)
        .where(
            and(
                isNotNull(dnsBlockLists.sourceUrl),
                or(
                    isNull(dnsBlockLists.lastFetchedAt),
                    and(
                        isNull(dnsBlockLists.lastFetchError),
                        lt(
                            dnsBlockLists.lastFetchedAt,
                            now - REFRESH_INTERVAL_SECONDS
                        )
                    ),
                    and(
                        isNotNull(dnsBlockLists.lastFetchError),
                        lt(
                            dnsBlockLists.lastFetchedAt,
                            now - RETRY_INTERVAL_SECONDS
                        )
                    )
                )
            )
        );

    // One at a time: lists can be large and there is no hurry.
    for (const { dnsBlockListId } of due) {
        await refreshRemoteList(dnsBlockListId);
    }
}

let refresherStarted = false;

/** Starts the periodic refresh of lists fetched from a URL. */
export function startRemoteListRefresher(): void {
    if (refresherStarted) return;
    refresherStarted = true;

    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await refreshDueLists();
        } catch (error) {
            logger.error("DNS remote list refresh failed:", error);
        } finally {
            running = false;
        }
    };

    // Spread instances out a little after startup.
    setTimeout(tick, 30_000 + Math.random() * 60_000).unref();
    setInterval(tick, CHECK_INTERVAL_MS).unref();
}

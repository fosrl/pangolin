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

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, dnsBlockLists, type DnsBlockList } from "@server/db";
import config from "@server/lib/config";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { and, asc, eq } from "drizzle-orm";
import { listDomains, parseList } from "@server/lib/dnsBlocklist/parse";
import { pushPoliciesForRoles } from "@server/lib/dnsBlocklist";
import { assertSafeOutboundUrl } from "@server/lib/outboundUrlGuard";
import {
    loadRemoteList,
    refreshRemoteList
} from "#private/lib/dnsBlocklist/remoteLists";
import {
    domainLimitError,
    getOrgListUsage,
    listCountLimitError,
    OrgListsBusyError,
    withOrgListsLock
} from "#private/lib/dnsBlocklist/orgLimits";
import { getRoleIdsUsingList } from "./util";
import {
    DNS_LIST_TYPES,
    DNS_REMOTE_LIST_MAX_BYTES,
    type CreateDnsBlockListResponse,
    type DnsBlockListDetail,
    type DnsBlockListSummary,
    type DnsListType,
    type GetDnsBlockListResponse,
    type ListDnsBlockListsResponse,
    type RefreshDnsBlockListResponse,
    type UpdateDnsBlockListResponse
} from "@server/routers/dnsBlocking/types";

const orgParamsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const listParamsSchema = z.strictObject({
    orgId: z.string().nonempty(),
    listId: z.coerce.number<string>().int().positive()
});

const sourceUrlSchema = z
    .string()
    .trim()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), {
        message: "Must be an http or https URL"
    })
    .pipe(z.url());

const createBodySchema = z
    .strictObject({
        name: z.string().trim().min(1).max(255),
        description: z.string().trim().max(1000).nullable().optional(),
        // Fixed once the list exists
        listType: z.enum(DNS_LIST_TYPES).optional(),
        // A list is either typed in (domains, in any supported format) or
        // fetched from a URL and refreshed daily (sourceUrl). Not both.
        domains: z.string().max(DNS_REMOTE_LIST_MAX_BYTES).optional(),
        sourceUrl: sourceUrlSchema.optional(),
        // Send browsers to the block page instead of failing the lookup.
        // Ignored for allow lists.
        showBlockPage: z.boolean().optional()
    })
    .refine((b) => (b.domains === undefined) !== (b.sourceUrl === undefined), {
        message: "Provide either domains or sourceUrl"
    });

const updateBodySchema = z.strictObject({
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(1000).nullable().optional(),
    // Only for lists without a sourceUrl
    domains: z.string().max(DNS_REMOTE_LIST_MAX_BYTES).optional(),
    // Only for lists fetched from a URL; a new URL is fetched right away
    sourceUrl: sourceUrlSchema.optional(),
    showBlockPage: z.boolean().optional()
});

// Normalizes typed-in text. Returns an error message when it cannot be used,
// so a typo-only paste does not silently save an empty list.
function normalizeDomains(
    text: string,
    listType: DnsListType
):
    | { domains: string; count: number; skippedLines: number }
    | { error: string } {
    const parsed = parseList(text);
    const domains = listDomains(parsed, listType);
    if (domains.size === 0 && text.trim().length > 0) {
        return { error: "No valid domain names found" };
    }
    const maxDomains = config.getRawConfig().dns_blocklists.max_list_domains;
    if (domains.size > maxDomains) {
        return {
            error: `A list can have at most ${maxDomains} domains`
        };
    }
    return {
        domains: [...domains].sort().join("\n"),
        count: domains.size,
        skippedLines: parsed.skipped
    };
}

function toSummary(
    list: Omit<DnsBlockList, "domains" | "etag" | "orgId">
): DnsBlockListSummary {
    return {
        dnsBlockListId: list.dnsBlockListId,
        name: list.name,
        description: list.description,
        listType: list.listType === "allow" ? "allow" : "block",
        domainCount: list.domainCount,
        showBlockPage: list.listType === "allow" ? false : list.showBlockPage,
        sourceUrl: list.sourceUrl,
        lastFetchedAt: list.lastFetchedAt,
        lastFetchError: list.lastFetchError,
        skippedLines: list.skippedLines,
        updatedAt: list.updatedAt
    };
}

function toDetail(list: DnsBlockList): DnsBlockListDetail {
    return { ...toSummary(list), domains: list.domains };
}

async function findList(
    orgId: string,
    listId: number
): Promise<DnsBlockList | undefined> {
    const [list] = await db
        .select()
        .from(dnsBlockLists)
        .where(
            and(
                eq(dnsBlockLists.dnsBlockListId, listId),
                eq(dnsBlockLists.orgId, orgId)
            )
        )
        .limit(1);
    return list;
}

function badRequest(error: z.ZodError) {
    return createHttpError(HttpCode.BAD_REQUEST, fromError(error).toString());
}

/**
 * Runs a write that adds domains to the org's lists under the org's DNS list
 * lock. fn returns an error message when a limit stops it.
 */
async function writeWithinOrgLimits<T>(
    orgId: string,
    fn: () => Promise<{ error: string } | { value: T }>
): Promise<{ error: createHttpError.HttpError } | { value: T }> {
    try {
        const result = await withOrgListsLock(orgId, fn);
        if ("error" in result) {
            return {
                error: createHttpError(HttpCode.BAD_REQUEST, result.error)
            };
        }
        return result;
    } catch (error) {
        if (error instanceof OrgListsBusyError) {
            return {
                error: createHttpError(HttpCode.CONFLICT, error.message)
            };
        }
        throw error;
    }
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/dns-block-lists",
    description:
        "List the custom DNS lists (block and allow) of an organization.",
    tags: [OpenAPITags.Org],
    request: { params: orgParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function listDnsBlockLists(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId } = parsedParams.data;

        const rows = await db
            .select({
                dnsBlockListId: dnsBlockLists.dnsBlockListId,
                name: dnsBlockLists.name,
                description: dnsBlockLists.description,
                listType: dnsBlockLists.listType,
                domainCount: dnsBlockLists.domainCount,
                showBlockPage: dnsBlockLists.showBlockPage,
                sourceUrl: dnsBlockLists.sourceUrl,
                lastFetchedAt: dnsBlockLists.lastFetchedAt,
                lastFetchError: dnsBlockLists.lastFetchError,
                skippedLines: dnsBlockLists.skippedLines,
                updatedAt: dnsBlockLists.updatedAt
            })
            .from(dnsBlockLists)
            .where(eq(dnsBlockLists.orgId, orgId))
            .orderBy(asc(dnsBlockLists.name));

        return response<ListDnsBlockListsResponse>(res, {
            data: { lists: rows.map(toSummary) },
            success: true,
            error: false,
            message: "DNS lists retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/dns-block-list/{listId}",
    description: "Get a custom DNS list, including its domains.",
    tags: [OpenAPITags.Org],
    request: { params: listParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function getDnsBlockList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId, listId } = parsedParams.data;

        const list = await findList(orgId, listId);
        if (!list) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }

        return response<GetDnsBlockListResponse>(res, {
            data: toDetail(list),
            success: true,
            error: false,
            message: "DNS list retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/dns-block-list",
    description:
        "Create a custom DNS list. listType (block or allow) can't be changed later. Give either domains or a sourceUrl to fetch the list from daily.",
    tags: [OpenAPITags.Org],
    request: {
        params: orgParamsSchema,
        body: {
            content: { "application/json": { schema: createBodySchema } }
        }
    },
    responses: { 201: { description: "Successful response" } }
});

export async function createDnsBlockList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = orgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = createBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { orgId } = parsedParams.data;
        const { name, description, domains, sourceUrl, showBlockPage } =
            parsedBody.data;
        const listType: DnsListType = parsedBody.data.listType ?? "block";
        const now = Math.floor(Date.now() / 1000);

        // Checked again before the insert; this just avoids a download that
        // can't be saved.
        const countError = listCountLimitError(await getOrgListUsage(orgId));
        if (countError) {
            return next(createHttpError(HttpCode.BAD_REQUEST, countError));
        }

        let content: {
            domains: string;
            domainCount: number;
            skippedLines: number;
            sourceUrl: string | null;
            etag: string | null;
            lastFetchedAt: number | null;
        };
        if (sourceUrl !== undefined) {
            // Fetch now so a wrong URL is reported here rather than later.
            try {
                await assertSafeOutboundUrl(sourceUrl);
                const loaded = await loadRemoteList(sourceUrl, listType);
                content = {
                    domains: loaded.domains,
                    domainCount: loaded.count,
                    skippedLines: loaded.skippedLines,
                    sourceUrl,
                    etag: loaded.etag,
                    lastFetchedAt: now
                };
            } catch (error: any) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        `Could not load the list: ${error?.message ?? error}`
                    )
                );
            }
        } else {
            const normalized = normalizeDomains(domains ?? "", listType);
            if ("error" in normalized) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, normalized.error)
                );
            }
            content = {
                domains: normalized.domains,
                domainCount: normalized.count,
                skippedLines: normalized.skippedLines,
                sourceUrl: null,
                etag: null,
                lastFetchedAt: null
            };
        }

        const inserted = await writeWithinOrgLimits<DnsBlockList>(
            orgId,
            async () => {
                const usage = await getOrgListUsage(orgId);
                const limitError =
                    listCountLimitError(usage) ??
                    domainLimitError(usage.domains, 0, content.domainCount);
                if (limitError) return { error: limitError };

                const [row] = await db
                    .insert(dnsBlockLists)
                    .values({
                        orgId,
                        name,
                        description: description ?? null,
                        listType,
                        showBlockPage:
                            listType === "allow"
                                ? false
                                : (showBlockPage ?? false),
                        ...content,
                        updatedAt: now
                    })
                    .returning();
                return { value: row };
            }
        );
        if ("error" in inserted) return next(inserted.error);
        const list = inserted.value;

        // No role can reference a new list yet, so there is nothing to push.

        return response<CreateDnsBlockListResponse>(res, {
            data: toDetail(list),
            success: true,
            error: false,
            message: "DNS list created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/dns-block-list/{listId}",
    description:
        "Update a custom DNS list. domains can only be set on lists without a sourceUrl, and sourceUrl only on lists fetched from a URL.",
    tags: [OpenAPITags.Org],
    request: {
        params: listParamsSchema,
        body: {
            content: { "application/json": { schema: updateBodySchema } }
        }
    },
    responses: { 200: { description: "Successful response" } }
});

export async function updateDnsBlockList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const parsedBody = updateBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(badRequest(parsedBody.error));
        }
        const { orgId, listId } = parsedParams.data;
        const { name, description, domains, sourceUrl, showBlockPage } =
            parsedBody.data;

        const existing = await findList(orgId, listId);
        if (!existing) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }
        const listType: DnsListType =
            existing.listType === "allow" ? "allow" : "block";
        const isRemote = existing.sourceUrl !== null;

        if (isRemote && domains !== undefined) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "The domains of a list fetched from a URL can't be edited"
                )
            );
        }
        if (!isRemote && sourceUrl !== undefined) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "A list that was typed in can't be switched to a URL"
                )
            );
        }

        const now = Math.floor(Date.now() / 1000);
        const changes: Partial<DnsBlockList> = {
            name,
            description: description ?? null
        };
        if (listType === "block" && showBlockPage !== undefined) {
            changes.showBlockPage = showBlockPage;
        }

        if (domains !== undefined) {
            const normalized = normalizeDomains(domains, listType);
            if ("error" in normalized) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, normalized.error)
                );
            }
            changes.domains = normalized.domains;
            changes.domainCount = normalized.count;
            changes.skippedLines = normalized.skippedLines;
        }

        if (sourceUrl !== undefined && sourceUrl !== existing.sourceUrl) {
            try {
                await assertSafeOutboundUrl(sourceUrl);
                const loaded = await loadRemoteList(sourceUrl, listType);
                changes.sourceUrl = sourceUrl;
                changes.domains = loaded.domains;
                changes.domainCount = loaded.count;
                changes.skippedLines = loaded.skippedLines;
                changes.etag = loaded.etag;
                changes.lastFetchedAt = now;
                changes.lastFetchError = null;
            } catch (error: any) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        `Could not load the list: ${error?.message ?? error}`
                    )
                );
            }
        }

        // updatedAt is part of the list's cache key on the server; only move
        // it when what devices get changes.
        const devicesAffected =
            (changes.domains !== undefined &&
                changes.domains !== existing.domains) ||
            (changes.showBlockPage !== undefined &&
                changes.showBlockPage !== existing.showBlockPage);
        if (devicesAffected) changes.updatedAt = now;

        const update = async () => {
            const [row] = await db
                .update(dnsBlockLists)
                .set(changes)
                .where(
                    and(
                        eq(dnsBlockLists.dnsBlockListId, listId),
                        eq(dnsBlockLists.orgId, orgId)
                    )
                )
                .returning();
            return row as DnsBlockList | undefined;
        };

        let list: DnsBlockList | undefined;
        const newCount = changes.domainCount;
        if (newCount !== undefined && newCount > existing.domainCount) {
            const updated = await writeWithinOrgLimits(orgId, async () => {
                const others = await getOrgListUsage(orgId, listId);
                const limitError = domainLimitError(
                    others.domains,
                    existing.domainCount,
                    newCount
                );
                if (limitError) return { error: limitError };
                return { value: await update() };
            });
            if ("error" in updated) return next(updated.error);
            list = updated.value;
        } else {
            list = await update();
        }
        if (!list) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }

        if (devicesAffected) {
            // Connected devices of every role using this list get the change.
            await pushPoliciesForRoles(
                orgId,
                await getRoleIdsUsingList(listId)
            );
        }

        return response<UpdateDnsBlockListResponse>(res, {
            data: toDetail(list),
            success: true,
            error: false,
            message: "DNS list updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/dns-block-list/{listId}/refresh",
    description:
        "Fetch a custom DNS list from its sourceUrl now instead of waiting for the daily refresh.",
    tags: [OpenAPITags.Org],
    request: { params: listParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function refreshDnsBlockList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(badRequest(parsedParams.error));
        }
        const { orgId, listId } = parsedParams.data;

        const existing = await findList(orgId, listId);
        if (!existing) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }
        if (!existing.sourceUrl) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "This list is not fetched from a URL"
                )
            );
        }

        // A failure is recorded on the list (lastFetchError) and the old
        // domains stay in use, so the response is still the list.
        await refreshRemoteList(listId, { force: true });

        const list = await findList(orgId, listId);
        if (!list) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }

        return response<RefreshDnsBlockListResponse>(res, {
            data: toDetail(list),
            success: true,
            error: false,
            message: "DNS list refreshed",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

registry.registerPath({
    method: "delete",
    path: "/org/{orgId}/dns-block-list/{listId}",
    description: "Delete a custom DNS list.",
    tags: [OpenAPITags.Org],
    request: { params: listParamsSchema },
    responses: { 200: { description: "Successful response" } }
});

export async function deleteDnsBlockList(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }
        const { orgId, listId } = parsedParams.data;

        // The roles using the list are lost once it is deleted (the join rows
        // cascade), so find them first.
        const roleIds = await getRoleIdsUsingList(listId);

        const deleted = await db
            .delete(dnsBlockLists)
            .where(
                and(
                    eq(dnsBlockLists.dnsBlockListId, listId),
                    eq(dnsBlockLists.orgId, orgId)
                )
            )
            .returning({ dnsBlockListId: dnsBlockLists.dnsBlockListId });

        if (deleted.length === 0) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "DNS list not found")
            );
        }

        await pushPoliciesForRoles(orgId, roleIds);

        return response<null>(res, {
            data: null,
            success: true,
            error: false,
            message: "DNS list deleted successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

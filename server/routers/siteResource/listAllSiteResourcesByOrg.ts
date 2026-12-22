import {
    db,
    DB_TYPE,
    Label,
    SiteResource,
    roleSiteResources,
    siteNetworks,
    siteResourceLabels,
    siteResources,
    sites,
    labels,
    userSiteResources
} from "@server/db";
import response from "@server/lib/response";
import logger from "@server/logger";
import { OpenAPITags, registry } from "@server/openApi";
import { PaginationSchema } from "@server/lib/openapi/pagination";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import HttpCode from "@server/types/HttpCode";
import type { PaginatedResponse } from "@server/types/Pagination";
import { and, asc, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { createSelectSchema } from "drizzle-zod";
import { SiteResourceSchema } from "@server/routers/siteResource/types";

const listAllSiteResourcesByOrgParamsSchema = z.strictObject({
    orgId: z.string()
});

const listAllSiteResourcesByOrgQuerySchema = z.strictObject({
    pageSize: z.coerce
        .number<string>() // for prettier formatting
        .int()
        .positive()
        .optional()
        .catch(20)
        .default(20)
        .openapi({
            type: "integer",
            default: 20,
            description: "Number of items per page"
        }),
    page: z.coerce
        .number<string>() // for prettier formatting
        .int()
        .min(0)
        .optional()
        .catch(1)
        .default(1)
        .openapi({
            type: "integer",
            default: 1,
            description: "Page number to retrieve"
        }),
    query: z.string().optional(),
    mode: z
        .enum(["host", "cidr", "http", "ssh", "inference", "gateway"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["host", "cidr", "http", "ssh", "inference", "gateway"],
            description: "Filter site resources by mode"
        }),
    sort_by: z
        .enum(["name"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["name"],
            description: "Field to sort by"
        }),
    order: z
        .enum(["asc", "desc"])
        .optional()
        .default("asc")
        .catch("asc")
        .openapi({
            type: "string",
            enum: ["asc", "desc"],
            default: "asc",
            description: "Sort order"
        }),
    siteId: z.coerce.number<string>().int().positive().optional().openapi({
        type: "integer",
        description:
            "When set, only site resources associated with this site (via network) are returned"
    }),
    roleId: z.coerce.number<string>().int().positive().optional().openapi({
        type: "integer",
        description:
            "When set, only site resources this role has been given access to are returned"
    }),
    status: z
        .enum(["pending", "approved"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["pending", "approved"],
            description: "Filter by site resource status"
        }),
    enabled: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional()
        .catch(undefined)
        .openapi({
            type: "boolean",
            description: "Filter site resources based on enabled status"
        }),
    labels: z
        .preprocess((val) => {
            if (val === undefined || val === null || val === "") {
                return undefined;
            }
            if (Array.isArray(val)) {
                return val;
            }
            // the array is returned as this
            if (typeof val === "string") {
                return val.split(",");
            }
            return undefined;
        }, z.array(z.string()))
        .optional()
        .catch([])
        .openapi({
            type: "array",
            description: "Filter by resource labels"
        })
});

export type ListAllSiteResourcesByOrgResponse = z.infer<
    typeof ListAllSiteResourcesByOrgResponseDataSchema
>;

/**
 * Returns an aggregation expression compatible with both SQLite and PostgreSQL.
 * - SQLite:    json_group_array(col)  → returns a JSON array string, parsed after fetch
 * - PostgreSQL: array_agg(col)        → returns a native array
 */
function aggCol<T>(column: any) {
    if (DB_TYPE === "sqlite") {
        // json_group_array will include NULLs for left-joined missing rows;
        // we filter them out in transformSiteResourceRow keeping arrays aligned.
        return sql<T>`json_group_array(${column})`;
    }
    return sql<T>`COALESCE(array_agg(${column}) FILTER (WHERE ${sites.siteId} IS NOT NULL), '{}')`;
}

/**
 * For SQLite the aggregated columns come back as JSON strings; parse them into
 * proper arrays. For PostgreSQL the driver already returns native arrays, so
 * the row is returned unchanged.
 */
function transformSiteResourceRow(row: any) {
    if (DB_TYPE !== "sqlite") {
        return row;
    }
    const siteIdsRaw = JSON.parse(row.siteIds) as (number | null)[];
    const siteNamesRaw = JSON.parse(row.siteNames) as (string | null)[];
    const siteNiceIdsRaw = JSON.parse(row.siteNiceIds) as (string | null)[];
    const siteAddressesRaw = JSON.parse(row.siteAddresses) as (string | null)[];
    const siteOnlinesRaw = JSON.parse(row.siteOnlines) as (0 | 1 | null)[];

    // When a site resource has no associated sites (left join produced no
    // matches), the aggregated arrays will contain a single NULL entry. Strip
    // those out, keeping the parallel arrays aligned by siteId presence.
    const siteIds: number[] = [];
    const siteNames: string[] = [];
    const siteNiceIds: string[] = [];
    const siteAddresses: (string | null)[] = [];
    const siteOnlines: boolean[] = [];
    for (let i = 0; i < siteIdsRaw.length; i++) {
        if (siteIdsRaw[i] == null) continue;
        siteIds.push(siteIdsRaw[i] as number);
        siteNames.push((siteNamesRaw[i] ?? "") as string);
        siteNiceIds.push((siteNiceIdsRaw[i] ?? "") as string);
        siteAddresses.push(siteAddressesRaw[i] ?? null);
        siteOnlines.push(siteOnlinesRaw[i] === 1);
    }

    return {
        ...row,
        siteNames,
        siteNiceIds,
        siteIds,
        siteAddresses,
        siteOnlines
    };
}

function querySiteResourcesBase() {
    return db
        .select({
            siteResourceId: siteResources.siteResourceId,
            orgId: siteResources.orgId,
            niceId: siteResources.niceId,
            name: siteResources.name,
            mode: siteResources.mode,
            ssl: siteResources.ssl,
            scheme: siteResources.scheme,
            proxyPort: siteResources.proxyPort,
            destinationPort: siteResources.destinationPort,
            destination: siteResources.destination,
            enabled: siteResources.enabled,
            alias: siteResources.alias,
            aliasAddress: siteResources.aliasAddress,
            cidrAlias: siteResources.cidrAlias,
            tcpPortRangeString: siteResources.tcpPortRangeString,
            udpPortRangeString: siteResources.udpPortRangeString,
            disableIcmp: siteResources.disableIcmp,
            jit: siteResources.jit,
            allowAiTranslation: siteResources.allowAiTranslation,
            authDaemonMode: siteResources.authDaemonMode,
            authDaemonPort: siteResources.authDaemonPort,
            pamMode: siteResources.pamMode,
            subdomain: siteResources.subdomain,
            domainId: siteResources.domainId,
            fullDomain: siteResources.fullDomain,
            networkId: siteResources.networkId,
            defaultNetworkId: siteResources.defaultNetworkId,
            siteNames: aggCol<string[]>(sites.name),
            siteNiceIds: aggCol<string[]>(sites.niceId),
            siteIds: aggCol<number[]>(sites.siteId),
            siteAddresses: aggCol<(string | null)[]>(sites.address),
            siteOnlines: aggCol<boolean[]>(sites.online)
        })
        .from(siteResources)
        .leftJoin(
            siteNetworks,
            eq(siteResources.networkId, siteNetworks.networkId)
        )
        .leftJoin(sites, eq(siteNetworks.siteId, sites.siteId))
        .groupBy(siteResources.siteResourceId);
}

const SiteResourceLabelSchema = createSelectSchema(labels, {
    labelId: (s) => s.openapi({ description: "Numeric ID of the label." }),
    name: (s) => s.openapi({ description: "Label name." }),
    color: (s) => s.openapi({ description: "Label color." })
}).pick({ labelId: true, name: true, color: true });

const SiteResourceWithSitesSchema = SiteResourceSchema.extend({
    siteIds: z.array(z.number().int()).openapi({
        description:
            "IDs of the sites that can serve this resource. Parallel to siteNames, siteNiceIds, siteAddresses and siteOnlines."
    }),
    siteNames: z
        .array(z.string())
        .openapi({ description: "Names of the sites." }),
    siteNiceIds: z.array(z.string()).openapi({
        description: "Nice IDs of the sites."
    }),
    siteAddresses: z.array(z.string().nullable()).openapi({
        description: "Overlay addresses of the sites."
    }),
    siteOnlines: z.array(z.boolean()).openapi({
        description: "Whether each site is currently online."
    }),
    labels: z.array(SiteResourceLabelSchema).optional().openapi({
        description: "Labels attached to the resource."
    })
});

const ListAllSiteResourcesByOrgResponseDataSchema = z.object({
    siteResources: z.array(SiteResourceWithSitesSchema),
    pagination: PaginationSchema
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/site-resources",
    description: "List all site resources for an organization.",
    tags: [OpenAPITags.PrivateResourceLegacy],
    request: {
        params: listAllSiteResourcesByOrgParamsSchema,
        query: listAllSiteResourcesByOrgQuerySchema
    },
    responses: createApiSuccessResponses(
        ListAllSiteResourcesByOrgResponseDataSchema
    )
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/private-resources",
    description: "List all site resources for an organization.",
    tags: [OpenAPITags.PrivateResource],
    request: {
        params: listAllSiteResourcesByOrgParamsSchema,
        query: listAllSiteResourcesByOrgQuerySchema
    },
    responses: createApiSuccessResponses(
        ListAllSiteResourcesByOrgResponseDataSchema
    )
});

export async function listAllSiteResourcesByOrg(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = listAllSiteResourcesByOrgParamsSchema.safeParse(
            req.params
        );
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedQuery = listAllSiteResourcesByOrgQuerySchema.safeParse(
            req.query
        );
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const {
            page,
            pageSize,
            query,
            mode,
            sort_by,
            order,
            siteId,
            roleId,
            status,
            enabled,
            labels: labelFilter
        } = parsedQuery.data;

        let accessibleSiteResourceIds: number[];
        if (req.user) {
            const accessibleSiteResources = await db
                .select({
                    siteResourceId: sql<number>`COALESCE(${userSiteResources.siteResourceId}, ${roleSiteResources.siteResourceId})`
                })
                .from(userSiteResources)
                .fullJoin(
                    roleSiteResources,
                    eq(
                        userSiteResources.siteResourceId,
                        roleSiteResources.siteResourceId
                    )
                )
                .where(
                    or(
                        eq(userSiteResources.userId, req.user.userId),
                        inArray(
                            roleSiteResources.roleId,
                            req.userOrgRoleIds ?? []
                        )
                    )
                );
            accessibleSiteResourceIds = accessibleSiteResources.map(
                (row) => row.siteResourceId
            );
        } else {
            const allOrgSiteResources = await db
                .select({ siteResourceId: siteResources.siteResourceId })
                .from(siteResources)
                .where(eq(siteResources.orgId, orgId));
            accessibleSiteResourceIds = allOrgSiteResources.map(
                (row) => row.siteResourceId
            );
        }

        const conditions = [
            and(
                eq(siteResources.orgId, orgId),
                inArray(siteResources.siteResourceId, accessibleSiteResourceIds)
            )
        ];

        if (siteId != null) {
            // Keep inner joins here: filtering by a specific site implies the
            // resource must have at least one matching site.
            const resourcesForSite = db
                .select({ id: siteResources.siteResourceId })
                .from(siteResources)
                .innerJoin(
                    siteNetworks,
                    eq(siteResources.networkId, siteNetworks.networkId)
                )
                .innerJoin(sites, eq(siteNetworks.siteId, sites.siteId))
                .where(
                    and(
                        eq(siteResources.orgId, orgId),
                        eq(sites.orgId, orgId),
                        eq(sites.siteId, siteId)
                    )
                );
            conditions.push(
                inArray(siteResources.siteResourceId, resourcesForSite)
            );
        }

        if (mode) {
            conditions.push(eq(siteResources.mode, mode));
        }

        if (roleId != null) {
            conditions.push(
                inArray(
                    siteResources.siteResourceId,
                    db
                        .select({ id: roleSiteResources.siteResourceId })
                        .from(roleSiteResources)
                        .where(eq(roleSiteResources.roleId, roleId))
                )
            );
        }

        if (typeof status !== "undefined") {
            conditions.push(eq(siteResources.status, status));
        }

        if (typeof enabled !== "undefined") {
            conditions.push(eq(siteResources.enabled, enabled));
        }

        if (labelFilter && labelFilter.length > 0) {
            conditions.push(
                inArray(
                    siteResources.siteResourceId,
                    db
                        .select({ id: siteResourceLabels.siteResourceId })
                        .from(siteResourceLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, siteResourceLabels.labelId)
                        )
                        .where(inArray(labels.name, labelFilter))
                )
            );
        }

        if (query) {
            const q = "%" + query.toLowerCase() + "%";
            const queryList = [
                like(sql`LOWER(${siteResources.name})`, q),
                like(sql`LOWER(${siteResources.niceId})`, q),
                like(sql`LOWER(${siteResources.destination})`, q),
                like(sql`LOWER(${siteResources.alias})`, q),
                like(sql`LOWER(${siteResources.aliasAddress})`, q),
                like(sql`LOWER(${siteResources.cidrAlias})`, q),
                like(sql`LOWER(${sites.name})`, q),
                inArray(
                    siteResources.siteResourceId,
                    db
                        .select({ id: siteResourceLabels.siteResourceId })
                        .from(siteResourceLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, siteResourceLabels.labelId)
                        )
                        .where(like(sql`LOWER(${labels.name})`, q))
                )
            ];

            conditions.push(or(...queryList));
        }

        const baseQuery = querySiteResourcesBase().where(and(...conditions));

        const countQuery = db.$count(
            querySiteResourcesBase()
                .where(and(...conditions))
                .as("filtered_site_resources")
        );

        const [siteResourcesRaw, totalCount] = await Promise.all([
            baseQuery
                .limit(pageSize)
                .offset(pageSize * (page - 1))
                .orderBy(
                    sort_by
                        ? order === "asc"
                            ? asc(siteResources[sort_by])
                            : desc(siteResources[sort_by])
                        : asc(siteResources.name)
                ),
            countQuery
        ]);

        const siteResourcesList = siteResourcesRaw.map(
            transformSiteResourceRow
        );

        const siteResourceIdList = siteResourcesList.map(
            (r) => r.siteResourceId
        );

        let labelsForSiteResources: Array<{
            labelId: number;
            name: string;
            color: string;
            siteResourceId: number;
        }> = [];

        if (siteResourceIdList.length > 0) {
            labelsForSiteResources = await db
                .select({
                    labelId: labels.labelId,
                    name: labels.name,
                    color: labels.color,
                    siteResourceId: siteResourceLabels.siteResourceId
                })
                .from(labels)
                .innerJoin(
                    siteResourceLabels,
                    eq(siteResourceLabels.labelId, labels.labelId)
                )
                .where(
                    inArray(
                        siteResourceLabels.siteResourceId,
                        siteResourceIdList
                    )
                )
                .orderBy(asc(siteResourceLabels.siteResourceLabelId));
        }

        return response<ListAllSiteResourcesByOrgResponse>(res, {
            data: {
                siteResources: siteResourcesList.map((r) => ({
                    ...r,
                    labels: labelsForSiteResources.filter(
                        (l) => l.siteResourceId === r.siteResourceId
                    )
                })),
                pagination: {
                    total: totalCount,
                    pageSize,
                    page
                }
            },
            success: true,
            error: false,
            message: "Site resources retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error("Error listing all site resources by org:", error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to list site resources"
            )
        );
    }
}

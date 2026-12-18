import {
    alias,
    db,
    labels,
    resourceHeaderAuth,
    resourceLabels,
    resourcePassword,
    resourcePincode,
    resourcePolicies,
    resourcePolicyHeaderAuth,
    resourcePolicyPassword,
    resourcePolicyPincode,
    resources,
    roleResources,
    sites,
    targetHealthCheck,
    targets,
    userResources,
    type Label
} from "@server/db";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { effectiveMtlsSql } from "@server/lib/mtls";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import response from "@server/lib/response";
import logger from "@server/logger";
import { OpenAPITags, registry } from "@server/openApi";
import {
    PaginationSchema,
    LimitOffsetPaginationSchema
} from "@server/lib/openapi/pagination";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import HttpCode from "@server/types/HttpCode";
import type { PaginatedResponse } from "@server/types/Pagination";
import {
    and,
    asc,
    count,
    desc,
    eq,
    inArray,
    isNull,
    like,
    not,
    or,
    sql,
    type SQL
} from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromZodError } from "zod-validation-error";
import { createSelectSchema } from "drizzle-zod";

// Mounted at /org/:orgId/resources and at /site/:siteId/resources
const listResourcesParamsSchema = z.strictObject({
    orgId: z.string().optional(),
    siteId: z.coerce.number<string>().int().positive().optional()
});

const listResourcesSchema = z.strictObject({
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
    sort_by: z
        .literal("name")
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
    enabled: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional()
        .catch(undefined)
        .openapi({
            type: "boolean",
            description: "Filter resources based on enabled status"
        }),
    authState: z
        .enum(["protected", "not_protected", "none"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["protected", "not_protected", "none"],
            description:
                "Filter resources based on authentication state. `protected` means the resource has at least one auth mechanism (password, pincode, header auth, SSO, email whitelist, or mTLS). `not_protected` means the resource has no auth mechanisms. `none` means the resource is not protected by HTTP (i.e. it has no auth mechanisms and http is false)."
        }),
    healthStatus: z
        .enum(["healthy", "degraded", "unhealthy", "unknown"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["healthy", "degraded", "offline", "unknown"],
            description:
                "Filter resources based on health status of their targets. `healthy` means all targets are healthy. `degraded` means at least one target is unhealthy, but not all are unhealthy. `offline` means all targets are unhealthy. `unknown` means all targets have unknown health status."
        }),
    protocol: z
        .enum(["http", "https", "tcp", "udp", "ssh", "rdp", "vnc", "inference"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: [
                "http",
                "https",
                "tcp",
                "udp",
                "ssh",
                "rdp",
                "vnc",
                "inference"
            ],
            description:
                "Filter resources by protocol. `http` and `https` match HTTP resources without and with SSL respectively."
        }),
    siteId: z.coerce.number<string>().int().positive().optional().openapi({
        type: "integer",
        description:
            "When set, only resources that have at least one target on this site are returned"
    }),
    status: z
        .enum(["pending", "approved"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["pending", "approved"],
            description: "Filter by resource status"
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

// grouped by resource with targets[])
export type ResourceWithTargets = ListResourcesResponse["resources"][number];

function queryResourcesBase() {
    const sharedPolicy = alias(resourcePolicies, "sharedPolicy");
    const defaultPolicy = alias(resourcePolicies, "defaultPolicy");
    const sharedPolicyPincode = alias(
        resourcePolicyPincode,
        "sharedPolicyPincode"
    );
    const defaultPolicyPincode = alias(
        resourcePolicyPincode,
        "defaultPolicyPincode"
    );
    const sharedPolicyPassword = alias(
        resourcePolicyPassword,
        "sharedPolicyPassword"
    );
    const defaultPolicyPassword = alias(
        resourcePolicyPassword,
        "defaultPolicyPassword"
    );
    const sharedPolicyHeaderAuth = alias(
        resourcePolicyHeaderAuth,
        "sharedPolicyHeaderAuth"
    );
    const defaultPolicyHeaderAuth = alias(
        resourcePolicyHeaderAuth,
        "defaultPolicyHeaderAuth"
    );

    const effectivePasswordId = sql<number | null>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyPassword.passwordId}
                ELSE ${defaultPolicyPassword.passwordId}
            END,
            ${resourcePassword.passwordId}
        )
    `;
    const effectivePincodeId = sql<number | null>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyPincode.pincodeId}
                ELSE ${defaultPolicyPincode.pincodeId}
            END,
            ${resourcePincode.pincodeId}
        )
    `;
    const effectiveHeaderAuthId = sql<number | null>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyHeaderAuth.headerAuthId}
                ELSE ${defaultPolicyHeaderAuth.headerAuthId}
            END,
            ${resourceHeaderAuth.headerAuthId}
        )
    `;
    const effectiveSso = sql<boolean>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicy.sso}
                ELSE ${defaultPolicy.sso}
            END,
            false
        )
    `;
    const effectiveWhitelist = sql<boolean>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicy.emailWhitelistEnabled}
                ELSE ${defaultPolicy.emailWhitelistEnabled}
            END,
            false
        )
    `;
    const effectiveHeaderAuthExtendedCompatibility = sql<boolean>`
        COALESCE(
            CASE
                WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyHeaderAuth.extendedCompatibility}
                ELSE ${defaultPolicyHeaderAuth.extendedCompatibility}
            END,
            false
        )
    `;

    return db
        .select({
            resourceId: resources.resourceId,
            name: resources.name,
            ssl: resources.ssl,
            fullDomain: resources.fullDomain,
            passwordId: effectivePasswordId,
            sso: effectiveSso,
            pincodeId: effectivePincodeId,
            whitelist: effectiveWhitelist,
            mtls: effectiveMtlsSql(sharedPolicy, defaultPolicy),
            proxyPort: resources.proxyPort,
            enabled: resources.enabled,
            domainId: resources.domainId,
            niceId: resources.niceId,
            wildcard: resources.wildcard,
            mode: resources.mode,
            health: resources.health,
            allowAiTranslation: resources.allowAiTranslation,
            headerAuthId: effectiveHeaderAuthId,
            headerAuthExtendedCompatibility:
                effectiveHeaderAuthExtendedCompatibility
        })
        .from(resources)
        .leftJoin(
            resourcePincode,
            eq(resourcePincode.resourceId, resources.resourceId)
        )
        .leftJoin(
            resourcePassword,
            eq(resourcePassword.resourceId, resources.resourceId)
        )
        .leftJoin(
            resourceHeaderAuth,
            eq(resourceHeaderAuth.resourceId, resources.resourceId)
        )
        .leftJoin(
            sharedPolicy,
            eq(sharedPolicy.resourcePolicyId, resources.resourcePolicyId)
        )
        .leftJoin(
            sharedPolicyPincode,
            eq(
                sharedPolicyPincode.resourcePolicyId,
                sharedPolicy.resourcePolicyId
            )
        )
        .leftJoin(
            sharedPolicyPassword,
            eq(
                sharedPolicyPassword.resourcePolicyId,
                sharedPolicy.resourcePolicyId
            )
        )
        .leftJoin(
            sharedPolicyHeaderAuth,
            eq(
                sharedPolicyHeaderAuth.resourcePolicyId,
                sharedPolicy.resourcePolicyId
            )
        )
        .leftJoin(
            defaultPolicy,
            eq(
                defaultPolicy.resourcePolicyId,
                resources.defaultResourcePolicyId
            )
        )
        .leftJoin(
            defaultPolicyPincode,
            eq(
                defaultPolicyPincode.resourcePolicyId,
                defaultPolicy.resourcePolicyId
            )
        )
        .leftJoin(
            defaultPolicyPassword,
            eq(
                defaultPolicyPassword.resourcePolicyId,
                defaultPolicy.resourcePolicyId
            )
        )
        .leftJoin(
            defaultPolicyHeaderAuth,
            eq(
                defaultPolicyHeaderAuth.resourcePolicyId,
                defaultPolicy.resourcePolicyId
            )
        )
        .leftJoin(targets, eq(targets.resourceId, resources.resourceId))
        .leftJoin(
            targetHealthCheck,
            eq(targetHealthCheck.targetId, targets.targetId)
        )
        .groupBy(
            resources.resourceId,
            resourcePincode.pincodeId,
            resourcePassword.passwordId,
            resourceHeaderAuth.headerAuthId,
            sharedPolicy.resourcePolicyId,
            sharedPolicy.sso,
            sharedPolicy.emailWhitelistEnabled,
            sharedPolicyPincode.pincodeId,
            sharedPolicyPassword.passwordId,
            sharedPolicyHeaderAuth.headerAuthId,
            sharedPolicyHeaderAuth.extendedCompatibility,
            defaultPolicy.resourcePolicyId,
            defaultPolicy.sso,
            defaultPolicy.emailWhitelistEnabled,
            defaultPolicyPincode.pincodeId,
            defaultPolicyPassword.passwordId,
            defaultPolicyHeaderAuth.headerAuthId,
            defaultPolicyHeaderAuth.extendedCompatibility
        );
}

export type ListResourcesResponse = z.infer<
    typeof ListResourcesResponseDataSchema
>;

const ResourceListItemSchema = createSelectSchema(resources, {
    resourceId: (s) =>
        s.openapi({ description: "Numeric ID of the public resource." }),
    niceId: (s) =>
        s.openapi({
            description:
                "Human readable ID of the resource, unique within the organization."
        }),
    name: (s) => s.openapi({ description: "Resource name." }),
    ssl: (s) =>
        s.openapi({
            description: "Whether the resource is served over HTTPS."
        }),
    fullDomain: (s) =>
        s.openapi({
            description: "Full domain the resource is served on (http mode)."
        }),
    domainId: (s) =>
        s.openapi({
            description:
                "ID of the domain the resource is served on (http mode)."
        }),
    proxyPort: (s) =>
        s.openapi({
            description:
                "Public port the resource listens on (tcp and udp mode)."
        }),
    enabled: (s) =>
        s.openapi({
            description: "Whether the resource currently accepts traffic."
        }),
    wildcard: (s) =>
        s.openapi({
            description:
                "Whether the resource matches all subdomains of its domain."
        }),
    health: (s) =>
        s.openapi({
            description: "Aggregate health of the resource's targets."
        }),
    allowAiTranslation: (s) =>
        s.openapi({
            description:
                "For inference-mode resources: whether the AI gateway serves client API formats an attached provider doesn't speak natively, by translating requests and responses."
        })
})
    .pick({
        resourceId: true,
        niceId: true,
        name: true,
        ssl: true,
        fullDomain: true,
        domainId: true,
        proxyPort: true,
        enabled: true,
        wildcard: true,
        health: true,
        allowAiTranslation: true
    })
    .extend({
        mode: z
            .string()
            .nullable()
            .openapi({ description: "How the resource is exposed." }),
        passwordId: z.number().int().nullable().openapi({
            description:
                "ID of the password the resource is protected with, if any."
        }),
        pincodeId: z.number().int().nullable().openapi({
            description:
                "ID of the PIN code the resource is protected with, if any."
        }),
        headerAuthId: z.number().int().nullable().openapi({
            description: "ID of the header authentication credential, if any."
        }),
        sso: z.boolean().openapi({
            description:
                "Whether users must sign in with the platform to access the resource."
        }),
        whitelist: z.boolean().openapi({
            description:
                "Whether access is limited to a list of one-time-password emails."
        }),
        mtls: z.boolean().openapi({
            description:
                "Whether clients must present a certificate (mutual TLS)."
        }),
        targets: z
            .array(
                z.object({
                    targetId: z
                        .number()
                        .int()
                        .openapi({ description: "Numeric ID of the target." }),
                    ip: z.string().openapi({
                        description: "IP address or hostname of the target."
                    }),
                    port: z
                        .number()
                        .int()
                        .openapi({ description: "Port of the target." }),
                    enabled: z.boolean().openapi({
                        description: "Whether the target receives traffic."
                    }),
                    healthStatus: z
                        .enum(["healthy", "unhealthy", "unknown"])
                        .nullable()
                        .openapi({
                            description: "Current health of the target."
                        }),
                    siteName: z.string().nullable().openapi({
                        description:
                            "Name of the site that connects to the target."
                    })
                })
            )
            .openapi({ description: "Targets of the resource." }),
        sites: z
            .array(
                z.object({
                    siteId: z
                        .number()
                        .int()
                        .openapi({ description: "Numeric ID of the site." }),
                    siteName: z.string().openapi({ description: "Site name." }),
                    siteNiceId: z.string().openapi({
                        description: "Human readable ID of the site."
                    }),
                    online: z.boolean().optional().openapi({
                        description:
                            "Whether the site is connected. Not set for local sites."
                    })
                })
            )
            .openapi({
                description: "Sites that serve the resource's targets."
            }),
        labels: z
            .array(
                z.object({
                    labelId: z
                        .number()
                        .int()
                        .openapi({ description: "Numeric ID of the label." }),
                    name: z.string().openapi({ description: "Label name." }),
                    color: z.string().openapi({ description: "Label color." })
                })
            )
            .optional()
            .openapi({ description: "Labels attached to the resource." })
    });

const ListResourcesResponseDataSchema = z.object({
    resources: z.array(ResourceListItemSchema),
    pagination: PaginationSchema
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/resources",
    description: "List resources for an organization.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: z.object({
            orgId: z.string()
        }),
        query: listResourcesSchema
    },
    responses: createApiSuccessResponses(ListResourcesResponseDataSchema)
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/public-resources",
    description: "List resources for an organization.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: z.object({
            orgId: z.string()
        }),
        query: listResourcesSchema
    },
    responses: createApiSuccessResponses(ListResourcesResponseDataSchema)
});

registry.registerPath({
    method: "get",
    path: "/site/{siteId}/resources",
    description:
        "List resources that have at least one target on a site. Takes the same filters as listing an organization's resources.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: z.object({
            siteId: z.string()
        }),
        query: listResourcesSchema.omit({ siteId: true })
    },
    responses: createApiSuccessResponses(ListResourcesResponseDataSchema)
});

registry.registerPath({
    method: "get",
    path: "/site/{siteId}/public-resources",
    description:
        "List resources that have at least one target on a site. Takes the same filters as listing an organization's resources.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: z.object({
            siteId: z.string()
        }),
        query: listResourcesSchema.omit({ siteId: true })
    },
    responses: createApiSuccessResponses(ListResourcesResponseDataSchema)
});

export async function listResources(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedQuery = listResourcesSchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromZodError(parsedQuery.error)
                )
            );
        }
        const {
            page,
            pageSize,
            authState,
            enabled,
            query,
            healthStatus,
            protocol,
            sort_by,
            order,
            status,
            labels: labelFilter
        } = parsedQuery.data;

        const parsedParams = listResourcesParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromZodError(parsedParams.error)
                )
            );
        }

        // On /site/:siteId/resources the site comes from the path (the
        // access middleware has checked it) and decides the org.
        const siteId = parsedParams.data.siteId ?? parsedQuery.data.siteId;
        let orgId = parsedParams.data.orgId;
        if (parsedParams.data.siteId !== undefined) {
            const [site] = await db
                .select({ orgId: sites.orgId })
                .from(sites)
                .where(eq(sites.siteId, parsedParams.data.siteId))
                .limit(1);
            if (!site) {
                return next(
                    createHttpError(
                        HttpCode.NOT_FOUND,
                        `Site with ID ${parsedParams.data.siteId} not found`
                    )
                );
            }
            orgId = site.orgId;
        }

        if (!orgId) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "Invalid organization ID")
            );
        }

        if (req.user && orgId && orgId !== req.userOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        let accessibleResources: Array<{ resourceId: number }>;
        if (req.user) {
            accessibleResources = await db
                .select({
                    resourceId: sql<number>`COALESCE(${userResources.resourceId}, ${roleResources.resourceId})`
                })
                .from(userResources)
                .fullJoin(
                    roleResources,
                    eq(userResources.resourceId, roleResources.resourceId)
                )
                .where(
                    or(
                        eq(userResources.userId, req.user!.userId),
                        inArray(roleResources.roleId, req.userOrgRoleIds!)
                    )
                );
        } else {
            accessibleResources = await db
                .select({
                    resourceId: resources.resourceId
                })
                .from(resources)
                .where(eq(resources.orgId, orgId));
        }

        const accessibleResourceIds = accessibleResources.map(
            (resource) => resource.resourceId
        );

        const conditions = [
            and(
                inArray(resources.resourceId, accessibleResourceIds),
                eq(resources.orgId, orgId)
            )
        ];

        if (typeof enabled !== "undefined") {
            conditions.push(eq(resources.enabled, enabled));
        }

        if (typeof authState !== "undefined") {
            const sharedPolicy = alias(resourcePolicies, "sharedPolicy");
            const defaultPolicy = alias(resourcePolicies, "defaultPolicy");
            const sharedPolicyPincode = alias(
                resourcePolicyPincode,
                "sharedPolicyPincode"
            );
            const defaultPolicyPincode = alias(
                resourcePolicyPincode,
                "defaultPolicyPincode"
            );
            const sharedPolicyPassword = alias(
                resourcePolicyPassword,
                "sharedPolicyPassword"
            );
            const defaultPolicyPassword = alias(
                resourcePolicyPassword,
                "defaultPolicyPassword"
            );
            const sharedPolicyHeaderAuth = alias(
                resourcePolicyHeaderAuth,
                "sharedPolicyHeaderAuth"
            );
            const defaultPolicyHeaderAuth = alias(
                resourcePolicyHeaderAuth,
                "defaultPolicyHeaderAuth"
            );

            const effectiveSso = sql<boolean>`
                COALESCE(
                    CASE
                        WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicy.sso}
                        ELSE ${defaultPolicy.sso}
                    END,
                    false
                )
            `;
            const effectiveWhitelist = sql<boolean>`
                COALESCE(
                    CASE
                        WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicy.emailWhitelistEnabled}
                        ELSE ${defaultPolicy.emailWhitelistEnabled}
                    END,
                    false
                )
            `;
            const effectiveHeaderAuthId = sql<number | null>`
                COALESCE(
                    CASE
                        WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyHeaderAuth.headerAuthId}
                        ELSE ${defaultPolicyHeaderAuth.headerAuthId}
                    END,
                    ${resourceHeaderAuth.headerAuthId}
                )
            `;
            const effectivePincodeId = sql<number | null>`
                COALESCE(
                    CASE
                        WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyPincode.pincodeId}
                        ELSE ${defaultPolicyPincode.pincodeId}
                    END,
                    ${resourcePincode.pincodeId}
                )
            `;
            const effectivePasswordId = sql<number | null>`
                COALESCE(
                    CASE
                        WHEN ${sharedPolicy.resourcePolicyId} IS NOT NULL THEN ${sharedPolicyPassword.passwordId}
                        ELSE ${defaultPolicyPassword.passwordId}
                    END,
                    ${resourcePassword.passwordId}
                )
            `;
            const effectiveMtls = effectiveMtlsSql(sharedPolicy, defaultPolicy);
            const browserGatewayModes = ["http", "ssh", "rdp", "vnc"] as const;

            switch (authState) {
                case "none":
                    conditions.push(
                        // TODO: Does inference belong here?
                        or(eq(resources.mode, "tcp"), eq(resources.mode, "udp"))
                    );
                    break;
                case "protected":
                    conditions.push(
                        and(
                            inArray(resources.mode, browserGatewayModes),
                            or(
                                effectiveSso,
                                effectiveWhitelist,
                                effectiveMtls,
                                not(isNull(effectiveHeaderAuthId)),
                                not(isNull(effectivePincodeId)),
                                not(isNull(effectivePasswordId))
                            )
                        )
                    );
                    break;
                case "not_protected":
                    conditions.push(
                        and(
                            inArray(resources.mode, browserGatewayModes),
                            not(effectiveSso),
                            not(effectiveWhitelist),
                            not(effectiveMtls),
                            isNull(effectiveHeaderAuthId),
                            isNull(effectivePincodeId),
                            isNull(effectivePasswordId)
                        )
                    );
                    break;
            }
        }

        if (typeof healthStatus !== "undefined") {
            conditions.push(eq(resources.health, healthStatus));
        }

        if (typeof protocol !== "undefined") {
            switch (protocol) {
                case "http":
                    conditions.push(
                        and(
                            eq(resources.mode, "http"),
                            eq(resources.ssl, false)
                        )
                    );
                    break;
                case "https":
                    conditions.push(
                        and(eq(resources.mode, "http"), eq(resources.ssl, true))
                    );
                    break;
                default:
                    conditions.push(eq(resources.mode, protocol));
                    break;
            }
        }

        if (typeof status !== "undefined") {
            conditions.push(eq(resources.status, status));
        }

        if (siteId != null) {
            const resourcesWithSite = db
                .select({ resourceId: targets.resourceId })
                .from(targets)
                .innerJoin(sites, eq(targets.siteId, sites.siteId))
                .where(and(eq(sites.orgId, orgId), eq(sites.siteId, siteId)));
            conditions.push(
                or(inArray(resources.resourceId, resourcesWithSite))
            );
        }

        if (labelFilter && labelFilter.length > 0) {
            conditions.push(
                inArray(
                    resources.resourceId,
                    db
                        .select({ id: resourceLabels.resourceId })
                        .from(resourceLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, resourceLabels.labelId)
                        )
                        .where(inArray(labels.name, labelFilter))
                )
            );
        }

        if (query) {
            const q = "%" + query.toLowerCase() + "%";
            const queryList = [
                like(sql`LOWER(${resources.name})`, q),
                like(sql`LOWER(${resources.niceId})`, q),
                like(sql`LOWER(${resources.fullDomain})`, q),
                inArray(
                    resources.resourceId,
                    db
                        .select({ id: resourceLabels.resourceId })
                        .from(resourceLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, resourceLabels.labelId)
                        )
                        .where(like(sql`LOWER(${labels.name})`, q))
                )
            ];

            conditions.push(or(...queryList));
        }

        const baseQuery = queryResourcesBase().where(and(...conditions));

        // we need to add `as` so that drizzle filters the result as a subquery
        const countQuery = db.$count(baseQuery.as("filtered_resources"));

        const [rows, totalCount] = await Promise.all([
            baseQuery
                .limit(pageSize)
                .offset(pageSize * (page - 1))
                .orderBy(
                    sort_by
                        ? order === "asc"
                            ? asc(resources[sort_by])
                            : desc(resources[sort_by])
                        : asc(resources.name)
                ),
            countQuery
        ]);

        const resourceIdList = rows.map((row) => row.resourceId);

        let labelsForResources: Array<{
            labelId: number;
            name: string;
            color: string;
            resourceId: number;
        }> = [];

        labelsForResources =
            resourceIdList.length === 0
                ? []
                : await db
                      .select({
                          labelId: labels.labelId,
                          name: labels.name,
                          color: labels.color,
                          resourceId: resourceLabels.resourceId
                      })
                      .from(labels)
                      .innerJoin(
                          resourceLabels,
                          eq(resourceLabels.labelId, labels.labelId)
                      )
                      .where(inArray(resourceLabels.resourceId, resourceIdList))
                      .orderBy(asc(resourceLabels.resourceLabelId));

        const allResourceTargets =
            resourceIdList.length === 0
                ? []
                : await db
                      .select({
                          targetId: targets.targetId,
                          resourceId: targets.resourceId,
                          siteId: targets.siteId,
                          ip: targets.ip,
                          port: targets.port,
                          enabled: targets.enabled,
                          healthStatus: targetHealthCheck.hcHealth,
                          hcEnabled: targetHealthCheck.hcEnabled,
                          siteName: sites.name,
                          siteNiceId: sites.niceId,
                          siteOnline: sites.online,
                          siteType: sites.type
                      })
                      .from(targets)
                      .where(inArray(targets.resourceId, resourceIdList))
                      .leftJoin(
                          targetHealthCheck,
                          eq(targetHealthCheck.targetId, targets.targetId)
                      )
                      .leftJoin(sites, eq(targets.siteId, sites.siteId));

        // avoids TS issues with reduce/never[]
        const map = new Map<number, ResourceWithTargets>();

        for (const row of rows) {
            let entry = map.get(row.resourceId);
            if (!entry) {
                entry = {
                    resourceId: row.resourceId,
                    niceId: row.niceId,
                    name: row.name,
                    ssl: row.ssl,
                    fullDomain: row.fullDomain,
                    passwordId: row.passwordId,
                    sso: row.sso ?? false,
                    pincodeId: row.pincodeId,
                    whitelist: row.whitelist ?? false,
                    mtls: Boolean(row.mtls),
                    proxyPort: row.proxyPort,
                    wildcard: row.wildcard,
                    mode: row.mode,
                    enabled: row.enabled,
                    domainId: row.domainId,
                    headerAuthId: row.headerAuthId,
                    health: row.health ?? null,
                    allowAiTranslation: row.allowAiTranslation,
                    targets: [],
                    sites: [],
                    labels: labelsForResources.filter(
                        (l) => l.resourceId === row.resourceId
                    )
                };
                map.set(row.resourceId, entry);
            }

            entry.targets = allResourceTargets.filter(
                (t) => t.resourceId === entry.resourceId
            );
        }

        for (const entry of map.values()) {
            const raw = allResourceTargets.filter(
                (t) => t.resourceId === entry.resourceId
            );
            const siteById = new Map<
                number,
                {
                    siteId: number;
                    siteName: string;
                    siteNiceId: string;
                    online?: boolean;
                }
            >();
            for (const t of raw) {
                if (typeof t.siteId !== "number" || siteById.has(t.siteId)) {
                    continue;
                }
                const isLocal = t.siteType === "local";
                siteById.set(t.siteId, {
                    siteId: t.siteId,
                    siteName: t.siteName ?? "",
                    siteNiceId: t.siteNiceId ?? "",
                    online: isLocal ? undefined : Boolean(t.siteOnline)
                });
            }
            entry.sites = Array.from(siteById.values());
        }

        const resourcesList: ResourceWithTargets[] = Array.from(map.values());

        return response<ListResourcesResponse>(res, {
            data: {
                resources: resourcesList,
                pagination: {
                    total: totalCount,
                    pageSize,
                    page
                }
            },
            success: true,
            error: false,
            message: "Resources retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

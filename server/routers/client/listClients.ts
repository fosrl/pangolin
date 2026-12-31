import { getTunnelIpv6Address } from "@server/lib/ip";
import {
    clientLabels,
    clientOrgRoles,
    clients,
    clientSitesAssociationsCache,
    currentFingerprint,
    db,
    labels,
    olms,
    orgs,
    roleClients,
    roles,
    sites,
    userClients,
    users,
    type Label
} from "@server/db";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import response from "@server/lib/response";
import logger from "@server/logger";
import { OpenAPITags, registry } from "@server/openApi";
import { PaginationSchema } from "@server/lib/openapi/pagination";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import HttpCode from "@server/types/HttpCode";
import type { PaginatedResponse } from "@server/types/Pagination";
import {
    and,
    asc,
    desc,
    eq,
    exists,
    inArray,
    isNull,
    like,
    or,
    sql,
    type SQL
} from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { createSelectSchema } from "drizzle-zod";

const listClientsParamsSchema = z.strictObject({
    orgId: z.string()
});

const listClientsSchema = z.strictObject({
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
        .enum(["name", "megabytesIn", "megabytesOut"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["name", "megabytesIn", "megabytesOut"],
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
    online: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional()
        .catch(undefined)
        .openapi({
            type: "boolean",
            description: "Filter by online status"
        }),
    agent: z
        .enum([
            "windows",
            "android",
            "cli",
            "olm",
            "macos",
            "ios",
            "ipados",
            "unknown"
        ])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: [
                "windows",
                "android",
                "cli",
                "olm",
                "macos",
                "ios",
                "ipados",
                "unknown"
            ],
            description:
                "Filter by agent type. Use 'unknown' to filter clients with no agent detected."
        }),
    status: z.preprocess(
        (val: string | undefined) => {
            if (val) {
                return val.split(","); // the search query array is an array joined by commas
            }
            return undefined;
        },
        z
            .array(z.enum(["active", "blocked", "archived"]))
            .optional()
            .default(["active"])
            .catch(["active"])
            .openapi({
                type: "array",
                items: {
                    type: "string",
                    enum: ["active", "blocked", "archived"]
                },
                default: ["active"],
                description:
                    "Filter by client status. Can be a comma-separated list of values. Defaults to 'active'."
            })
    ),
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
            description: "Filter by client labels"
        }),
    role_id: z
        .preprocess((val) => {
            if (val === undefined || val === null || val === "") {
                return undefined;
            }
            const raw = Array.isArray(val)
                ? val
                : typeof val === "string"
                  ? val.split(",")
                  : [val];
            const ids = raw
                .map((v) =>
                    typeof v === "string" ? parseInt(v, 10) : Number(v)
                )
                .filter((n) => Number.isInteger(n) && n > 0);
            return ids.length > 0 ? [...new Set(ids)] : undefined;
        }, z.array(z.number().int().positive()).optional())
        .catch(undefined)
        .openapi({
            type: "array",
            items: { type: "integer" },
            description:
                "Filter clients that have any of these role ids assigned (repeat query param or comma-separated)"
        })
});

function queryClientsBase() {
    return db
        .select({
            clientId: clients.clientId,
            orgId: clients.orgId,
            name: clients.name,
            pubKey: clients.pubKey,
            subnet: clients.subnet,
            orgIpv6Prefix: orgs.ipv6Prefix,
            megabytesIn: clients.megabytesIn,
            megabytesOut: clients.megabytesOut,
            orgName: orgs.name,
            type: clients.type,
            online: clients.online,
            olmVersion: olms.version,
            userId: clients.userId,
            username: users.username,
            userEmail: users.email,
            niceId: clients.niceId,
            agent: olms.agent,
            agentVersion: olms.agentVersion,
            approvalState: clients.approvalState,
            olmArchived: olms.archived,
            archived: clients.archived,
            blocked: clients.blocked
        })
        .from(clients)
        .leftJoin(orgs, eq(clients.orgId, orgs.orgId))
        .leftJoin(olms, eq(clients.clientId, olms.clientId))
        .leftJoin(users, eq(clients.userId, users.userId))
        .leftJoin(currentFingerprint, eq(olms.olmId, currentFingerprint.olmId));
}

async function getSiteAssociations(clientIds: number[]) {
    if (clientIds.length === 0) return [];

    return db
        .select({
            clientId: clientSitesAssociationsCache.clientId,
            siteId: clientSitesAssociationsCache.siteId,
            siteName: sites.name,
            siteNiceId: sites.niceId
        })
        .from(clientSitesAssociationsCache)
        .leftJoin(sites, eq(clientSitesAssociationsCache.siteId, sites.siteId))
        .where(inArray(clientSitesAssociationsCache.clientId, clientIds));
}

type ClientWithSites = Awaited<ReturnType<typeof queryClientsBase>>[0] & {
    sites: Array<{
        siteId: number;
        siteName: string | null;
        siteNiceId: string | null;
    }>;
    olmUpdateAvailable?: boolean;
    labels?: Array<Pick<Label, "labelId" | "name" | "color">>;
    roles: Array<{ roleId: number; name: string }>;
};

type OlmWithUpdateAvailable = ClientWithSites;

export type ListClientsResponse = z.infer<typeof ListClientsResponseDataSchema>;

const clientRoleRef = z.object({
    roleId: z
        .number()
        .int()
        .openapi({ description: "Numeric ID of the role." }),
    name: z.string().openapi({ description: "Role name." })
});

const ClientListItemSchema = createSelectSchema(clients, {
    clientId: (s) => s.openapi({ description: "Numeric ID of the client." }),
    orgId: (s) =>
        s.openapi({
            description: "ID of the organization the client belongs to."
        }),
    niceId: (s) =>
        s.openapi({
            description:
                "Human readable ID of the client, unique within the organization."
        }),
    name: (s) => s.openapi({ description: "Client name." }),
    pubKey: (s) =>
        s.openapi({ description: "WireGuard public key of the client." }),
    subnet: (s) =>
        s.openapi({
            description:
                "Address assigned to the client inside the overlay network."
        }),
    megabytesIn: (s) =>
        s.openapi({ description: "Megabytes received from the client." }),
    megabytesOut: (s) =>
        s.openapi({ description: "Megabytes sent to the client." }),
    type: (s) => s.openapi({ description: "Kind of client, for example olm." }),
    online: (s) =>
        s.openapi({
            description: "Whether the client is currently connected."
        }),
    userId: (s) =>
        s.openapi({
            description:
                "ID of the user that owns the client. Null for machine clients."
        }),
    approvalState: z
        .enum(["approved", "denied", "pending"])
        .nullable()
        .openapi({
            description:
                "Whether the client was approved by an admin. Only set when the owner's role requires device approval."
        }),
    archived: (s) =>
        s.openapi({
            description: "Whether the client is archived and hidden from lists."
        }),
    blocked: (s) =>
        s.openapi({
            description: "Whether the client is blocked from connecting."
        })
})
    .pick({
        clientId: true,
        orgId: true,
        niceId: true,
        name: true,
        pubKey: true,
        subnet: true,
        megabytesIn: true,
        megabytesOut: true,
        type: true,
        online: true,
        userId: true,
        approvalState: true,
        archived: true,
        blocked: true
    })
    .extend({
        orgName: z.string().nullable().openapi({
            description: "Name of the organization the client belongs to."
        }),
        ipv6Address: z.string().nullable().openapi({
            description:
                "IPv6 address of the client inside the overlay network, derived from its subnet and the organization's IPv6 prefix. Null when IPv6 over the tunnel is off."
        }),
        olmVersion: z
            .string()
            .nullable()
            .openapi({ description: "Version of the Olm agent." }),
        username: z
            .string()
            .nullable()
            .openapi({ description: "Username of the owning user." }),
        userEmail: z
            .string()
            .nullable()
            .openapi({ description: "Email of the owning user." }),
        agent: z
            .string()
            .nullable()
            .openapi({ description: "Name of the agent software." }),
        agentVersion: z.string().nullable().openapi({
            description: "Version of the agent software."
        }),
        olmArchived: z.boolean().nullable().openapi({
            description: "Whether the client's Olm agent is archived."
        }),
        sites: z
            .array(
                z.object({
                    siteId: z
                        .number()
                        .int()
                        .openapi({ description: "Numeric ID of the site." }),
                    siteName: z
                        .string()
                        .nullable()
                        .openapi({ description: "Site name." }),
                    siteNiceId: z.string().nullable().openapi({
                        description: "Human readable ID of the site."
                    })
                })
            )
            .openapi({ description: "Sites the client can currently reach." }),
        olmUpdateAvailable: z.boolean().optional().openapi({
            description: "Whether a newer Olm version is available."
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
            .openapi({ description: "Labels attached to the client." }),
        roles: z.array(clientRoleRef).openapi({
            description: "Roles assigned directly to the client."
        })
    });

const ListClientsResponseDataSchema = z.object({
    clients: z.array(ClientListItemSchema),
    pagination: PaginationSchema
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/clients",
    description: "List all clients for an organization.",
    tags: [OpenAPITags.Client],
    request: {
        query: listClientsSchema,
        params: listClientsParamsSchema
    },
    responses: createApiSuccessResponses(ListClientsResponseDataSchema)
});

export async function listClients(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedQuery = listClientsSchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error)
                )
            );
        }
        const {
            page,
            pageSize,
            online,
            query,
            status,
            agent,
            sort_by,
            order,
            labels: labelFilter,
            role_id: roleIdFilter
        } = parsedQuery.data;

        const parsedParams = listClientsParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error)
                )
            );
        }
        const { orgId } = parsedParams.data;

        if (req.user && orgId && orgId !== req.userOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        let accessibleClients;
        if (req.user) {
            accessibleClients = await db
                .select({
                    clientId: sql<number>`COALESCE(${userClients.clientId}, ${roleClients.clientId})`
                })
                .from(userClients)
                .fullJoin(
                    roleClients,
                    eq(userClients.clientId, roleClients.clientId)
                )
                .where(
                    or(
                        eq(userClients.userId, req.user!.userId),
                        inArray(roleClients.roleId, req.userOrgRoleIds!)
                    )
                );
        } else {
            accessibleClients = await db
                .select({ clientId: clients.clientId })
                .from(clients)
                .where(eq(clients.orgId, orgId));
        }

        const accessibleClientIds = accessibleClients.map(
            (client) => client.clientId
        );

        // Get client count with filter
        const conditions = [
            and(
                inArray(clients.clientId, accessibleClientIds),
                eq(clients.orgId, orgId),
                isNull(clients.userId)
            )
        ];

        if (typeof online !== "undefined") {
            conditions.push(eq(clients.online, online));
        }

        const agentValueMap = {
            windows: "Pangolin Windows",
            android: "Pangolin Android",
            ios: "Pangolin iOS",
            ipados: "Pangolin iPadOS",
            macos: "Pangolin macOS",
            cli: "Pangolin CLI",
            olm: "Olm CLI"
        } satisfies Record<
            Exclude<typeof agent, undefined | "unknown">,
            string
        >;
        if (typeof agent !== "undefined") {
            if (agent === "unknown") {
                conditions.push(isNull(olms.agent));
            } else {
                conditions.push(eq(olms.agent, agentValueMap[agent]));
            }
        }

        if (status.length > 0) {
            const filterAggregates: (SQL<unknown> | undefined)[] = [];

            if (status.includes("active")) {
                filterAggregates.push(
                    and(eq(clients.archived, false), eq(clients.blocked, false))
                );
            }

            if (status.includes("archived")) {
                filterAggregates.push(eq(clients.archived, true));
            }
            if (status.includes("blocked")) {
                filterAggregates.push(eq(clients.blocked, true));
            }

            conditions.push(or(...filterAggregates));
        }

        if (labelFilter && labelFilter.length > 0) {
            conditions.push(
                inArray(
                    clients.clientId,
                    db
                        .select({ id: clientLabels.clientId })
                        .from(clientLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, clientLabels.labelId)
                        )
                        .where(inArray(labels.name, labelFilter))
                )
            );
        }

        if (roleIdFilter && roleIdFilter.length > 0) {
            conditions.push(
                exists(
                    db
                        .select()
                        .from(clientOrgRoles)
                        .where(
                            and(
                                eq(clientOrgRoles.clientId, clients.clientId),
                                eq(clientOrgRoles.orgId, orgId),
                                inArray(clientOrgRoles.roleId, roleIdFilter)
                            )
                        )
                )
            );
        }

        if (query) {
            const q = "%" + query.toLowerCase() + "%";
            const queryList = [
                like(sql`LOWER(${clients.name})`, q),
                like(sql`LOWER(${clients.niceId})`, q),
                inArray(
                    clients.clientId,
                    db
                        .select({ id: clientLabels.clientId })
                        .from(clientLabels)
                        .innerJoin(
                            labels,
                            eq(labels.labelId, clientLabels.labelId)
                        )
                        .where(like(sql`LOWER(${labels.name})`, q))
                )
            ];

            conditions.push(or(...queryList));
        }

        const baseQuery = queryClientsBase().where(and(...conditions));

        const countQuery = db.$count(baseQuery.as("filtered_clients"));

        const listMachinesQuery = baseQuery
            .limit(pageSize)
            .offset(pageSize * (page - 1))
            .orderBy(
                sort_by
                    ? order === "asc"
                        ? asc(clients[sort_by])
                        : desc(clients[sort_by])
                    : asc(clients.name)
            );

        const [clientsList, totalCount] = await Promise.all([
            listMachinesQuery,
            countQuery
        ]);

        // Get associated sites for all clients
        const clientIds = clientsList.map((client) => client.clientId);
        const siteAssociations = await getSiteAssociations(clientIds);

        let labelsForClients: Array<{
            labelId: number;
            name: string;
            color: string;
            clientId: number;
        }> = [];

        if (clientIds.length > 0) {
            labelsForClients = await db
                .select({
                    labelId: labels.labelId,
                    name: labels.name,
                    color: labels.color,
                    clientId: clientLabels.clientId
                })
                .from(labels)
                .innerJoin(
                    clientLabels,
                    eq(clientLabels.labelId, labels.labelId)
                )
                .where(inArray(clientLabels.clientId, clientIds))
                .orderBy(asc(clientLabels.clientLabelId));
        }

        const rolesForClients =
            clientIds.length > 0
                ? await db
                      .select({
                          clientId: clientOrgRoles.clientId,
                          roleId: roles.roleId,
                          name: roles.name
                      })
                      .from(clientOrgRoles)
                      .innerJoin(roles, eq(roles.roleId, clientOrgRoles.roleId))
                      .where(
                          and(
                              inArray(clientOrgRoles.clientId, clientIds),
                              eq(clientOrgRoles.orgId, orgId)
                          )
                      )
                      .orderBy(asc(roles.name))
                : [];

        // Group site associations by client ID
        const sitesByClient = siteAssociations.reduce(
            (acc, association) => {
                if (!acc[association.clientId]) {
                    acc[association.clientId] = [];
                }
                acc[association.clientId].push({
                    siteId: association.siteId,
                    siteName: association.siteName,
                    siteNiceId: association.siteNiceId
                });
                return acc;
            },
            {} as Record<
                number,
                Array<{
                    siteId: number;
                    siteName: string | null;
                    siteNiceId: string | null;
                }>
            >
        );

        // Merge clients with their site associations and replace name with device name
        const clientsWithSites = clientsList.map(
            ({ orgIpv6Prefix, ...client }) => {
                return {
                    ...client,
                    ipv6Address:
                        getTunnelIpv6Address(client.subnet, orgIpv6Prefix) ??
                        null,
                    sites: sitesByClient[client.clientId] || [],
                    labels: labelsForClients.filter(
                        (l) => l.clientId === client.clientId
                    ),
                    roles: rolesForClients
                        .filter((r) => r.clientId === client.clientId)
                        .map(({ roleId, name }) => ({ roleId, name }))
                };
            }
        );

        // REMOVING THIS BECAUSE WE HAVE DIFFERENT TYPES OF CLIENTS NOW
        // const latestOlmVersionPromise = getLatestOlmVersion();

        // const olmsWithUpdates: OlmWithUpdateAvailable[] = clientsWithSites.map(
        //     (client) => {
        //         const OlmWithUpdate: OlmWithUpdateAvailable = { ...client };
        //         // Initially set to false, will be updated if version check succeeds
        //         OlmWithUpdate.olmUpdateAvailable = false;
        //         return OlmWithUpdate;
        //     }
        // );

        // Try to get the latest version, but don't block if it fails
        // try {
        //     const latestOlmVersion = await latestOlVersionPromise;

        //     if (latestOlVersion) {
        //         olmsWithUpdates.forEach((client) => {
        //             try {
        //                 client.olmUpdateAvailable = semver.lt(
        //                     client.olmVersion ? client.olmVersion : "",
        //                     latestOlVersion
        //                 );
        //             } catch (error) {
        //                 client.olmUpdateAvailable = false;
        //             }
        //         });
        //     }
        // } catch (error) {
        //     // Log the error but don't let it block the response
        //     logger.warn(
        //         "Failed to check for OLM updates, continuing without update info:",
        //         error
        //     );
        // }

        return response<ListClientsResponse>(res, {
            data: {
                clients: clientsWithSites,
                pagination: {
                    total: totalCount,
                    page,
                    pageSize
                }
            },
            success: true,
            error: false,
            message: "Clients retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

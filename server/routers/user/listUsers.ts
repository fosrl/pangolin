import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, idpOidcConfig } from "@server/db";
import { idp, idpOrg, roles, userOrgRoles, userOrgs, users } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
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
    sql
} from "drizzle-orm";
import logger from "@server/logger";
import { fromZodError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import {
    PaginationSchema,
    LimitOffsetPaginationSchema
} from "@server/lib/openapi/pagination";
import { roleManagementValues } from "@server/lib/userOrgRoleSources";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import type { PaginatedResponse } from "@server/types/Pagination";
import { UserType } from "@server/types/UserTypes";
import { createSelectSchema } from "drizzle-zod";

const listUsersParamsSchema = z.strictObject({
    orgId: z.string()
});

const listUsersSchema = z.strictObject({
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
        .enum(["username"])
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: ["username"],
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
    idp_id: z
        .preprocess(
            (val) => {
                if (val === undefined || val === null || val === "") {
                    return undefined;
                }
                if (val === "internal") {
                    return "internal";
                }
                if (typeof val === "string" && /^\d+$/.test(val)) {
                    return parseInt(val, 10);
                }
                return undefined;
            },
            z
                .union([z.literal("internal"), z.number().int().positive()])
                .optional()
        )
        .openapi({
            description:
                'Filter by identity provider id, or "internal" for internal users'
        }),
    role_id: z
        .preprocess(
            (val) => {
                if (val === undefined || val === null || val === "") {
                    return undefined;
                }
                const raw = Array.isArray(val) ? val : [val];
                const includeOwner = raw.some((v) => v === "owner");
                const nums = raw
                    .map((v) =>
                        typeof v === "string" ? parseInt(v, 10) : Number(v)
                    )
                    .filter((n) => Number.isInteger(n) && n > 0);
                const unique = [...new Set(nums)];
                if (!unique.length && !includeOwner) {
                    return undefined;
                }
                return { roleIds: unique, includeOwner };
            },
            z
                .object({
                    roleIds: z.array(z.number().int().positive()),
                    includeOwner: z.boolean()
                })
                .optional()
        )
        .openapi({
            description:
                'Filter users who have any of these role ids in the organization, or "owner" for organization owners (repeat query param)'
        }),
    auto_managed: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional()
        .catch(undefined)
        .openapi({
            type: "boolean",
            description:
                "Filter by whether the identity provider manages the user's membership and roles"
        }),
    role_management: z
        .enum(roleManagementValues)
        .optional()
        .catch(undefined)
        .openapi({
            type: "string",
            enum: [...roleManagementValues],
            description:
                "Filter by who manages the user's roles: the identity provider (idp), the identity provider with manual additions (idpWithManual), or admins (manual)"
        })
});

function queryUsersBase() {
    return db
        .select({
            id: users.userId,
            email: users.email,
            emailVerified: users.emailVerified,
            dateCreated: users.dateCreated,
            orgId: userOrgs.orgId,
            username: users.username,
            name: users.name,
            type: users.type,
            isOwner: userOrgs.isOwner,
            autoManaged: userOrgs.autoManaged,
            allowManualRoles: userOrgs.allowManualRoles,
            idpName: idp.name,
            idpId: users.idpId,
            idpType: idp.type,
            idpVariant: idpOidcConfig.variant,
            twoFactorEnabled: users.twoFactorEnabled
        })
        .from(users)
        .leftJoin(userOrgs, eq(users.userId, userOrgs.userId))
        .leftJoin(idp, eq(users.idpId, idp.idpId))
        .leftJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId));
}

export type ListUsersResponse = z.infer<typeof ListUsersResponseDataSchema>;

const OrgUserListItemSchema = createSelectSchema(users, {
    email: (s) => s.openapi({ description: "Email of the user." }),
    emailVerified: (s) =>
        s.openapi({ description: "Whether the user's email is verified." }),
    dateCreated: (s) =>
        s.openapi({ description: "ISO timestamp when the user was created." }),
    username: (s) => s.openapi({ description: "Username of the user." }),
    name: (s) => s.openapi({ description: "Display name of the user." }),
    type: (s) =>
        s.openapi({
            description:
                "How the user signs in, either an internal account or an identity provider type (e.g. oidc)."
        }),
    idpId: (s) =>
        s.openapi({
            description:
                "ID of the identity provider the user belongs to. Null for internal users."
        }),
    twoFactorEnabled: (s) =>
        s.openapi({
            description:
                "Whether the user has two-factor authentication enabled."
        })
})
    .pick({
        email: true,
        emailVerified: true,
        dateCreated: true,
        username: true,
        name: true,
        type: true,
        idpId: true,
        twoFactorEnabled: true
    })
    .extend({
        id: z.string().openapi({ description: "ID of the user." }),
        orgId: z
            .string()
            .nullable()
            .openapi({ description: "ID of the organization." }),
        isOwner: z
            .boolean()
            .openapi({
                description: "Whether the user owns the organization."
            })
            .nullable(),
        autoManaged: z
            .boolean()
            .openapi({
                description:
                    "Whether the identity provider manages this user's membership and roles."
            })
            .nullable(),
        allowManualRoles: z
            .boolean()
            .openapi({
                description:
                    "With autoManaged: whether admins can add roles on top of the ones the identity provider assigns."
            })
            .nullable(),
        idpName: z.string().nullable().openapi({
            description:
                "Name of the identity provider the user belongs to. Null for internal users."
        }),
        idpType: z.string().nullable().openapi({
            description: "Type of the identity provider the user belongs to."
        }),
        idpVariant: z.string().nullable().openapi({
            description:
                "Variant of the identity provider (for example the OIDC flavor)."
        }),
        roles: z
            .array(
                z.object({
                    roleId: z
                        .number()
                        .int()
                        .openapi({ description: "Numeric ID of the role." }),
                    roleName: z.string().openapi({ description: "Role name." })
                })
            )
            .openapi({ description: "Roles the user has in the organization." })
    });

const ListUsersResponseDataSchema = z.object({
    users: z.array(OrgUserListItemSchema),
    pagination: PaginationSchema
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/users",
    description: "List users in an organization.",
    tags: [OpenAPITags.User],
    request: {
        params: listUsersParamsSchema,
        query: listUsersSchema
    },
    responses: createApiSuccessResponses(ListUsersResponseDataSchema)
});

export async function listUsers(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedQuery = listUsersSchema.safeParse(req.query);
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
            sort_by,
            order,
            query,
            idp_id,
            role_id,
            auto_managed,
            role_management
        } = parsedQuery.data;
        const roleIds = role_id?.roleIds ?? [];
        const includeOwner = role_id?.includeOwner ?? false;

        const parsedParams = listUsersParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromZodError(parsedParams.error)
                )
            );
        }

        const { orgId } = parsedParams.data;

        if (typeof idp_id === "number") {
            const idpOk = await db
                .select({ one: sql`1` })
                .from(idpOrg)
                .where(and(eq(idpOrg.orgId, orgId), eq(idpOrg.idpId, idp_id)))
                .limit(1);
            if (idpOk.length === 0) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "idp_id is not linked to this organization"
                    )
                );
            }
        }

        if (roleIds.length > 0) {
            const validRoles = await db
                .select({ roleId: roles.roleId })
                .from(roles)
                .where(
                    and(eq(roles.orgId, orgId), inArray(roles.roleId, roleIds))
                );
            if (validRoles.length !== roleIds.length) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "One or more role_id values are not valid for this organization"
                    )
                );
            }
        }

        const conditions = [and(eq(userOrgs.orgId, orgId))];

        if (query) {
            conditions.push(
                or(
                    like(
                        sql`LOWER(${users.name})`,
                        "%" + query.toLowerCase() + "%"
                    ),
                    like(
                        sql`LOWER(${users.username})`,
                        "%" + query.toLowerCase() + "%"
                    ),
                    like(
                        sql`LOWER(${users.email})`,
                        "%" + query.toLowerCase() + "%"
                    )
                )
            );
        }

        if (idp_id === "internal") {
            conditions.push(eq(users.type, UserType.Internal));
        } else if (typeof idp_id === "number") {
            conditions.push(eq(users.idpId, idp_id));
        }

        if (auto_managed === true) {
            conditions.push(eq(userOrgs.autoManaged, true));
        } else if (auto_managed === false) {
            conditions.push(
                or(
                    eq(userOrgs.autoManaged, false),
                    isNull(userOrgs.autoManaged)
                )
            );
        }

        if (role_management === "manual") {
            conditions.push(
                or(
                    eq(userOrgs.autoManaged, false),
                    isNull(userOrgs.autoManaged)
                )
            );
        } else if (role_management) {
            conditions.push(
                and(
                    eq(userOrgs.autoManaged, true),
                    eq(
                        userOrgs.allowManualRoles,
                        role_management === "idpWithManual"
                    )
                )
            );
        }

        if (roleIds.length > 0 || includeOwner) {
            const roleFilterParts = [];

            if (includeOwner) {
                roleFilterParts.push(eq(userOrgs.isOwner, true));
            }

            if (roleIds.length > 0) {
                roleFilterParts.push(
                    exists(
                        db
                            .select()
                            .from(userOrgRoles)
                            .where(
                                and(
                                    eq(userOrgRoles.userId, users.userId),
                                    eq(userOrgRoles.orgId, orgId),
                                    inArray(userOrgRoles.roleId, roleIds)
                                )
                            )
                    )
                );
            }

            if (roleFilterParts.length === 1) {
                conditions.push(roleFilterParts[0]);
            } else if (roleFilterParts.length > 1) {
                conditions.push(or(...roleFilterParts));
            }
        }

        const countQuery = db.$count(
            queryUsersBase()
                .where(and(...conditions))
                .as("filtered_users")
        );

        const userListQuery = queryUsersBase()
            .where(and(...conditions))
            .limit(pageSize)
            .offset(pageSize * (page - 1))
            .orderBy(
                sort_by
                    ? order === "asc"
                        ? asc(users[sort_by])
                        : desc(users[sort_by])
                    : asc(users.name)
            );

        const [total, usersWithoutRoles] = await Promise.all([
            countQuery,
            userListQuery
        ]);

        const userIds = usersWithoutRoles.map((r) => r.id);
        const roleRows =
            userIds.length === 0
                ? []
                : await db
                      .select({
                          userId: userOrgRoles.userId,
                          roleId: userOrgRoles.roleId,
                          roleName: roles.name
                      })
                      .from(userOrgRoles)
                      .leftJoin(roles, eq(userOrgRoles.roleId, roles.roleId))
                      .where(
                          and(
                              eq(userOrgRoles.orgId, orgId),
                              inArray(userOrgRoles.userId, userIds)
                          )
                      );

        const rolesByUser = new Map<
            string,
            { roleId: number; roleName: string }[]
        >();
        for (const r of roleRows) {
            const list = rolesByUser.get(r.userId) ?? [];
            list.push({ roleId: r.roleId, roleName: r.roleName ?? "" });
            rolesByUser.set(r.userId, list);
        }

        const usersWithRoles: ListUsersResponse["users"] = [];

        for (const user of usersWithoutRoles) {
            const userRoles = rolesByUser.get(user.id) ?? [];
            usersWithRoles.push({
                ...user,
                roles: userRoles
            });
        }

        return response<ListUsersResponse>(res, {
            data: {
                users: usersWithRoles,
                pagination: {
                    total,
                    page,
                    pageSize
                }
            },
            success: true,
            error: false,
            message: "Users retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

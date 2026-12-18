import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { clients, db, primaryDb, Client } from "@server/db";
import { userOrgs, roles } from "@server/db";
import { eq, and } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { callerIsOrgAdmin } from "@server/lib/callerIsOrgAdmin";
import { OpenAPITags, registry } from "@server/openApi";
import {
    AddUserRoleLegacyResponseDataSchema,
    AddUserRoleLegacyResponse
} from "@server/routers/user/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import {
    rebuildClientAssociationsFromClient,
    isOrgRebuildRateLimited
} from "@server/lib/rebuildClientAssociations";
import { pushBlocklistForUser } from "@server/lib/dnsBlocklist";
import {
    applyRoleRowChanges,
    getUserOrgRoleRows
} from "@server/lib/userOrgRoles";
import {
    adminRoleEditErrorMessage,
    getRoleManagement,
    isAdminRoleEditError,
    planAdminRoleEdit
} from "@server/lib/userOrgRoleSources";
import { pushPoliciesForUser } from "@server/lib/dnsBlocklist";

/** Legacy path param order: /role/:roleId/add/:userId */
const addUserRoleLegacyParamsSchema = z.strictObject({
    roleId: z.coerce.number(),
    userId: z.string()
});

registry.registerPath({
    method: "post",
    path: "/role/{roleId}/add/{userId}",
    description:
        "Legacy: set exactly one role for the user (replaces any other roles the user has in the org).",
    tags: [OpenAPITags.Role, OpenAPITags.User],
    request: {
        params: addUserRoleLegacyParamsSchema
    },
    responses: createApiSuccessResponses(AddUserRoleLegacyResponseDataSchema)
});

export async function addUserRoleLegacy(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = addUserRoleLegacyParamsSchema.safeParse(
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

        const { userId, roleId } = parsedParams.data;

        if (req.user && !req.userOrg) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "You do not have access to this organization"
                )
            );
        }

        const [role] = await db
            .select()
            .from(roles)
            .where(eq(roles.roleId, roleId))
            .limit(1);

        if (!role) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, "Invalid role ID")
            );
        }

        if (role.isAdmin && !(await callerIsOrgAdmin(req, role.orgId))) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Only an administrator can assign an administrator role"
                )
            );
        }

        const [existingUser] = await db
            .select()
            .from(userOrgs)
            .where(
                and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, role.orgId))
            )
            .limit(1);

        if (!existingUser) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "User not found or does not belong to the specified organization"
                )
            );
        }

        if (existingUser.isOwner && role.isAdmin !== true) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "The organization owner must retain an administrator role"
                )
            );
        }

        const [roleInOrg] = await db
            .select()
            .from(roles)
            .where(and(eq(roles.roleId, roleId), eq(roles.orgId, role.orgId)))
            .limit(1);

        if (!roleInOrg) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "Role not found or does not belong to the specified organization"
                )
            );
        }

        if (await isOrgRebuildRateLimited(role.orgId)) {
            return next(
                createHttpError(
                    HttpCode.TOO_MANY_REQUESTS,
                    "Too many concurrent rebuild operations for this organization. Please retry after a moment."
                )
            );
        }

        // this route sets the user's only role
        const plan = planAdminRoleEdit(
            await getUserOrgRoleRows(userId, role.orgId),
            [roleId],
            getRoleManagement(existingUser)
        );
        if (isAdminRoleEditError(plan)) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    adminRoleEditErrorMessage(plan)
                )
            );
        }

        let orgClientsToRebuild: Client[] = [];

        await db.transaction(async (trx) => {
            await applyRoleRowChanges(trx, userId, role.orgId, plan);

            const orgClients = await trx
                .select()
                .from(clients)
                .where(
                    and(
                        eq(clients.userId, userId),
                        eq(clients.orgId, role.orgId)
                    )
                );

            orgClientsToRebuild = orgClients;
        });

        for (const orgClient of orgClientsToRebuild) {
            rebuildClientAssociationsFromClient(orgClient).catch((e) => {
                logger.error(
                    `Failed to rebuild client associations for client ${orgClient.clientId} after adding role: ${e}`
                );
            });
        }

        // The user's devices pick up the new blocklist right away.
        pushPoliciesForUser(role.orgId, userId);

        return response<AddUserRoleLegacyResponse>(res, {
            data: { ...existingUser, roleId },
            success: true,
            error: false,
            message: "Role added to user successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

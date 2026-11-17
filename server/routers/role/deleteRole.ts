import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { Client, clientOrgRoles, clients, db } from "@server/db";
import { roles, userOrgRoles } from "@server/db";
import { and, eq, exists, aliasedTable } from "drizzle-orm";
import { rebuildClientAssociationsFromClient } from "@server/lib/rebuildClientAssociations";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import {
    createApiSuccessResponses,
    NullDataSchema
} from "@server/lib/openapi/createApiResponseSchema";
import {
    pushBlocklistForRoles,
    pushBlocklistForClient
} from "@server/lib/dnsBlocklist";

const deleteRoleSchema = z.strictObject({
    roleId: z.coerce.number().int().positive()
});

const deleteRoleBodySchema = z.strictObject({
    roleId: z.coerce.number().int().positive()
});

registry.registerPath({
    method: "delete",
    path: "/role/{roleId}",
    description: "Delete a role.",
    tags: [OpenAPITags.Role],
    request: {
        params: deleteRoleSchema,
        body: {
            content: {
                "application/json": {
                    schema: deleteRoleBodySchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(NullDataSchema)
});

export async function deleteRole(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = deleteRoleSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = deleteRoleBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { roleId } = parsedParams.data;
        const { roleId: newRoleId } = parsedBody.data;

        if (roleId === newRoleId) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Cannot delete a role and assign the same role`
                )
            );
        }

        const role = await db
            .select()
            .from(roles)
            .where(eq(roles.roleId, roleId))
            .limit(1);

        if (role.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Role with ID ${roleId} not found`
                )
            );
        }

        if (role[0].isAdmin) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    `Cannot delete a Admin role`
                )
            );
        }

        const newRole = await db
            .select()
            .from(roles)
            .where(eq(roles.roleId, newRoleId))
            .limit(1);

        if (newRole.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Role with ID ${newRoleId} not found`
                )
            );
        }

        if (newRole[0].orgId !== role[0].orgId) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Replacement role must belong to the same organization`
                )
            );
        }

        let clientsToRebuild: Client[] = [];
        await db.transaction(async (trx) => {
            // machine clients in this role lose it when the role is deleted
            // (clientOrgRoles cascades) and are not moved to the new role, so
            // their associations need to be rebuilt afterwards
            const machineClients = await trx
                .select({ client: clients })
                .from(clientOrgRoles)
                .innerJoin(
                    clients,
                    eq(clients.clientId, clientOrgRoles.clientId)
                )
                .where(eq(clientOrgRoles.roleId, roleId))
                .then((rows) => rows.map((row) => row.client));

            // user devices of members of this role lose the resource grants
            // the role carried (roleSiteResources cascades), so they need a
            // rebuild too
            const userDevices = await trx
                .select({ client: clients })
                .from(userOrgRoles)
                .innerJoin(
                    clients,
                    and(
                        eq(clients.userId, userOrgRoles.userId),
                        eq(clients.orgId, userOrgRoles.orgId)
                    )
                )
                .where(eq(userOrgRoles.roleId, roleId))
                .then((rows) => rows.map((row) => row.client));

            clientsToRebuild = [
                ...new Map(
                    [...machineClients, ...userDevices].map((c) => [
                        c.clientId,
                        c
                    ])
                ).values()
            ];

            const uorNewRole = aliasedTable(userOrgRoles, "user_org_roles_new");

            // Users who already have newRoleId: drop the old assignment only (unique on userId+orgId+roleId).
            await trx.delete(userOrgRoles).where(
                and(
                    eq(userOrgRoles.roleId, roleId),
                    exists(
                        trx
                            .select()
                            .from(uorNewRole)
                            .where(
                                and(
                                    eq(uorNewRole.userId, userOrgRoles.userId),
                                    eq(uorNewRole.orgId, userOrgRoles.orgId),
                                    eq(uorNewRole.roleId, newRoleId)
                                )
                            )
                    )
                )
            );

            await trx
                .update(userOrgRoles)
                .set({ roleId: newRoleId })
                .where(eq(userOrgRoles.roleId, roleId));

            await trx.delete(roles).where(eq(roles.roleId, roleId));
        });

        for (const client of clientsToRebuild) {
            rebuildClientAssociationsFromClient(client).catch((e) => {
                logger.error(
                    `Failed to rebuild client associations for client ${client.clientId} after deleting role ${roleId}: ${e}`
                );
            });
        }

        // Users who had the deleted role now hold the replacement role, and
        // machine clients lost it, so their devices need new blocklists.
        pushBlocklistForRoles(role[0].orgId, [newRoleId]);
        for (const machineClient of machineClientsToRebuild) {
            pushBlocklistForClient(machineClient.clientId);
        }

        return response(res, {
            data: null,
            success: true,
            error: false,
            message: "Role deleted successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

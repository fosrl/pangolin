import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, type Role } from "@server/db";
import { idpOrg, roleActions, roles } from "@server/db";
import { renameRoleInRoleMapping } from "@app/lib/idpRoleMapping";
import { and, eq } from "drizzle-orm";
import { ActionsEnum } from "@server/auth/actions";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { OpenAPITags, registry } from "@server/openApi";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { pushClientIdentitiesForRole } from "@server/lib/clientIdentities";

const updateRoleParamsSchema = z.strictObject({
    roleId: z.coerce.number().int().positive()
});

const sshSudoModeSchema = z.enum(["none", "full", "commands"]);

const updateRoleBodySchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        requireDeviceApproval: z.boolean().optional(),
        allowSsh: z.boolean().optional(),
        sshSudoMode: sshSudoModeSchema.optional(),
        sshSudoCommands: z.array(z.string()).optional(),
        sshCreateHomeDir: z.boolean().optional(),
        sshUnixGroups: z.array(z.string()).optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    });

export type UpdateRoleBody = z.infer<typeof updateRoleBodySchema>;

export type UpdateRoleResponse = Role;

registry.registerPath({
    method: "post",
    path: "/role/{roleId}",
    description: "Update a role.",
    tags: [OpenAPITags.Role],
    request: {
        params: updateRoleParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateRoleBodySchema
                }
            }
        }
    },
    responses: {
        200: {
            description: "Successful response",
            content: {
                "application/json": {
                    schema: z.object({
                        data: z.record(z.string(), z.any()).nullable(),
                        success: z.boolean(),
                        error: z.boolean(),
                        message: z.string(),
                        status: z.number()
                    })
                }
            }
        }
    }
});

export async function updateRole(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = updateRoleParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = updateRoleBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { roleId } = parsedParams.data;
        const body = parsedBody.data;
        const { allowSsh, ...restBody } = body;
        const updateData: Record<string, unknown> = { ...restBody };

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

        const orgId = role[0].orgId;
        const isAdminRole = role[0].isAdmin;

        if (isAdminRole) {
            delete updateData.name;
            delete updateData.description;
        }

        if (!orgId) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Role does not have an organization ID"
                )
            );
        }

        const isLicensedDeviceApprovals = await isLicensedOrSubscribed(
            orgId,
            tierMatrix.deviceApprovals
        );
        if (!isLicensedDeviceApprovals) {
            updateData.requireDeviceApproval = undefined;
        }

        const isLicensedSshPam = await isLicensedOrSubscribed(
            orgId,
            tierMatrix.roleBasedSSHControls
        );
        if (!isLicensedSshPam) {
            delete updateData.sshSudoMode;
            delete updateData.sshSudoCommands;
            delete updateData.sshCreateHomeDir;
            delete updateData.sshUnixGroups;
        } else {
            if (Array.isArray(updateData.sshSudoCommands)) {
                updateData.sshSudoCommands = JSON.stringify(
                    updateData.sshSudoCommands
                );
            }
            if (Array.isArray(updateData.sshUnixGroups)) {
                updateData.sshUnixGroups = JSON.stringify(
                    updateData.sshUnixGroups
                );
            }
        }

        const updatedRole = await db.transaction(async (trx) => {
            const result = await trx
                .update(roles)
                .set(updateData as typeof roles.$inferInsert)
                .where(eq(roles.roleId, roleId))
                .returning();

            if (result.length === 0) {
                return null;
            }

            // IdP role mappings refer to roles by name: keep them matching
            const newName = updateData.name;
            if (typeof newName === "string" && newName !== role[0].name) {
                await renameRoleInIdpMappings(
                    trx,
                    orgId,
                    role[0].name,
                    newName
                );
            }

            if (allowSsh === true) {
                const existing = await trx
                    .select()
                    .from(roleActions)
                    .where(
                        and(
                            eq(roleActions.roleId, roleId),
                            eq(roleActions.actionId, ActionsEnum.signSshKey)
                        )
                    )
                    .limit(1);
                if (existing.length === 0) {
                    await trx.insert(roleActions).values({
                        roleId,
                        actionId: ActionsEnum.signSshKey,
                        orgId: orgId!
                    });
                }
            } else if (allowSsh === false) {
                await trx
                    .delete(roleActions)
                    .where(
                        and(
                            eq(roleActions.roleId, roleId),
                            eq(roleActions.actionId, ActionsEnum.signSshKey)
                        )
                    );
            }

            return result[0];
        });

        if (!updatedRole) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Role with ID ${roleId} not found`
                )
            );
        }

        if (updateData.name !== undefined && updateData.name !== role[0].name) {
            // Role names are forwarded by newt as the Remote-Role header.
            pushClientIdentitiesForRole(roleId, orgId).catch((err) => {
                logger.error(
                    `Error pushing client identities after renaming role ${roleId}`,
                    err
                );
            });
        }

        return response(res, {
            data: updatedRole,
            success: true,
            error: false,
            message: "Role updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

/**
 * Renames a role in the role mappings of the org's IdPs (org IdPs and global
 * IdP policies), JIT and sync. Global IdP default mappings apply to every org,
 * so they keep the name; raw expressions are left as written.
 */
async function renameRoleInIdpMappings(
    trx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    orgId: string,
    oldName: string,
    newName: string
) {
    const policies = await trx
        .select({
            idpId: idpOrg.idpId,
            roleMapping: idpOrg.roleMapping,
            syncRoleMapping: idpOrg.syncRoleMapping
        })
        .from(idpOrg)
        .where(eq(idpOrg.orgId, orgId));

    for (const policy of policies) {
        const roleMapping = renameRoleInRoleMapping(
            policy.roleMapping,
            oldName,
            newName
        );
        const syncRoleMapping = renameRoleInRoleMapping(
            policy.syncRoleMapping,
            oldName,
            newName
        );
        if (roleMapping === null && syncRoleMapping === null) {
            continue;
        }

        await trx
            .update(idpOrg)
            .set({
                ...(roleMapping !== null ? { roleMapping } : {}),
                ...(syncRoleMapping !== null ? { syncRoleMapping } : {})
            })
            .where(
                and(eq(idpOrg.idpId, policy.idpId), eq(idpOrg.orgId, orgId))
            );
    }
}

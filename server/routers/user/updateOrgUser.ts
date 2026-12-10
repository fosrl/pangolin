import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db, userOrgs } from "@server/db";
import { and, eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { UserOrgSchema } from "@server/routers/user/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    getRoleManagement,
    roleManagementColumns
} from "@server/lib/userOrgRoleSources";

const paramsSchema = z.strictObject({
    userId: z.string(),
    orgId: z.string()
});

const bodySchema = z
    .strictObject({
        autoManaged: z.boolean().optional().openapi({
            description:
                "Whether an identity provider manages the user's membership and roles in the organization."
        }),
        allowManualRoles: z.boolean().optional().openapi({
            description:
                "With autoManaged: whether admins can add roles on top of the ones the identity provider assigns. Sync keeps those roles. Needs a plan with multiple roles per user."
        })
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    });

export type UpdateOrgUserResponse = z.infer<typeof UserOrgSchema>;

registry.registerPath({
    method: "post",
    path: "/org/{orgId}/user/{userId}",
    description: "Update a user in an org.",
    tags: [OpenAPITags.Org],
    request: {
        params: paramsSchema,
        body: {
            content: {
                "application/json": {
                    schema: bodySchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(UserOrgSchema)
});

export async function updateOrgUser(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { userId, orgId } = parsedParams.data;

        const [existingUser] = await db
            .select()
            .from(userOrgs)
            .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId)))
            .limit(1);

        if (!existingUser) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    "User not found in this organization"
                )
            );
        }

        const autoManaged =
            parsedBody.data.autoManaged ?? existingUser.autoManaged === true;
        const allowManualRoles =
            parsedBody.data.allowManualRoles ?? existingUser.allowManualRoles;

        if (!autoManaged && parsedBody.data.allowManualRoles === true) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "allowManualRoles only applies when autoManaged is true"
                )
            );
        }

        const mode = getRoleManagement({
            autoManaged,
            // meaningless without autoManaged, so it's cleared
            allowManualRoles: autoManaged && allowManualRoles
        });

        // manual roles on top of synced ones means several roles per user
        if (
            mode === "idpWithManual" &&
            getRoleManagement(existingUser) !== "idpWithManual" &&
            !(await isLicensedOrSubscribed(orgId, tierMatrix.fullRbac))
        ) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Allowing manual roles needs a plan with multiple roles per user"
                )
            );
        }

        // Turning manual roles off removes them at the user's next sync
        // (planSyncedRoles without keepManual), so the user is never left
        // without roles in between.
        const [updatedUser] = await db
            .update(userOrgs)
            .set(roleManagementColumns(mode))
            .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId)))
            .returning();

        return response<UpdateOrgUserResponse>(res, {
            data: updatedUser,
            success: true,
            error: false,
            message: "Org user updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { db, Resource } from "@server/db";
import { resources, userOrgs } from "@server/db";
import { and, eq } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import { getUserOrgRoleIds } from "@server/lib/userOrgRoles";
import {
    getRoleResourceAccess,
    getUserResourceAccess
} from "@server/db/queries/verifySessionQueries";
import { ownUserOrg } from "@server/lib/requestAuthState";
import { parseId } from "@server/lib/requestParams";

export async function verifyResourceAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    const userId = req.user!.userId;
    const resourceIdStr =
        req.params?.resourceId || req.body?.resourceId || req.query?.resourceId;
    // Only take the niceId/orgId pair from the route path. Reading it from the
    // query or body would let a caller authorize against an object they own
    // while the handler acts on the id in the path.
    const niceId =
        typeof req.params?.niceId === "string" ? req.params.niceId : undefined;
    const orgId =
        typeof req.params?.orgId === "string" ? req.params.orgId : undefined;

    try {
        if (!userId) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
            );
        }

        let resource: Resource | null = null;

        if (orgId && niceId) {
            const [resourceRes] = await db
                .select()
                .from(resources)
                .where(
                    and(
                        eq(resources.niceId, niceId),
                        eq(resources.orgId, orgId)
                    )
                )
                .limit(1);
            resource = resourceRes;
        } else {
            const resourceId = parseId(resourceIdStr);
            if (isNaN(resourceId)) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, "Invalid resource ID")
                );
            }

            const [resourceRes] = await db
                .select()
                .from(resources)
                .where(eq(resources.resourceId, resourceId))
                .limit(1);
            resource = resourceRes;
        }

        if (!resource) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Resource with ID ${resourceIdStr || niceId} not found`
                )
            );
        }

        if (!resource.orgId) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    `Resource with ID ${resourceIdStr || niceId} does not have an organization ID`
                )
            );
        }

        if (!ownUserOrg(req)) {
            const userOrgRole = await db
                .select()
                .from(userOrgs)
                .where(
                    and(
                        eq(userOrgs.userId, userId),
                        eq(userOrgs.orgId, resource.orgId)
                    )
                )
                .limit(1);
            req.userOrg = userOrgRole[0];
        }

        if (!req.userOrg || ownUserOrg(req)?.orgId !== resource.orgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                )
            );
        }

        if (req.orgPolicyAllowed === undefined && req.userOrg.orgId) {
            const policyCheck = await checkOrgAccessPolicy({
                orgId: req.userOrg.orgId,
                userId,
                session: req.session
            });
            req.orgPolicyAllowed = policyCheck.allowed;
            if (!policyCheck.allowed || policyCheck.error) {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "" + (policyCheck.error || "Unknown error")
                    )
                );
            }
        }

        req.userOrgRoleIds = await getUserOrgRoleIds(
            req.userOrg.userId,
            resource.orgId
        );
        req.userOrgId = resource.orgId;

        const roleResourceAccess =
            (req.userOrgRoleIds?.length ?? 0) > 0
                ? await getRoleResourceAccess(
                      resource.resourceId,
                      req.userOrgRoleIds!
                  )
                : null;

        if (roleResourceAccess) {
            return next();
        }

        const userResourceAccess = await getUserResourceAccess(
            userId,
            resource.resourceId
        );

        if (userResourceAccess) {
            return next();
        }

        return next(
            createHttpError(
                HttpCode.FORBIDDEN,
                "User does not have access to this resource"
            )
        );
    } catch (error) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Error verifying resource access"
            )
        );
    }
}

import { Request, Response, NextFunction } from "express";
import { db } from "@server/db";
import { sites, Site, userOrgs, userSites, roleSites, roles } from "@server/db";
import { and, eq, inArray, or } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { checkOrgAccessPolicy } from "#dynamic/lib/checkOrgAccessPolicy";
import { getUserOrgRoleIds } from "@server/lib/userOrgRoles";
import { ownUserOrg } from "@server/lib/requestAuthState";
import { parseId } from "@server/lib/requestParams";
import logger from "@server/logger";

export async function verifySiteAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    const userId = req.user!.userId; // Assuming you have user information in the request
    const siteIdStr =
        req.params?.siteId || req.body?.siteId || req.query?.siteId;
    // Only take the niceId/orgId pair from the route path. Reading it from the
    // query or body would let a caller authorize against an object they own
    // while the handler acts on the id in the path.
    const niceId =
        typeof req.params?.niceId === "string" ? req.params.niceId : undefined;
    const orgId =
        typeof req.params?.orgId === "string" ? req.params.orgId : undefined;

    if (!userId) {
        return next(
            createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
        );
    }

    try {
        let site: Site | null = null;

        if (niceId && orgId) {
            const [siteRes] = await db
                .select()
                .from(sites)
                .where(and(eq(sites.niceId, niceId), eq(sites.orgId, orgId)))
                .limit(1);

            site = siteRes;
        } else {
            const siteId = parseId(siteIdStr);
            if (isNaN(siteId)) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, "Invalid site ID")
                );
            }

            // Get the site
            const [siteRes] = await db
                .select()
                .from(sites)
                .where(eq(sites.siteId, siteId))
                .limit(1);

            site = siteRes;
        }

        if (!site) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Site with ID ${siteIdStr || niceId} not found`
                )
            );
        }

        if (!site.orgId) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    `Site with ID ${siteIdStr} does not have an organization ID`
                )
            );
        }

        if (req.userOrgId && site.orgId !== req.userOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this site"
                )
            );
        }

        if (!ownUserOrg(req)) {
            // Get user's role ID in the organization
            const userOrgRole = await db
                .select()
                .from(userOrgs)
                .where(
                    and(
                        eq(userOrgs.userId, userId),
                        eq(userOrgs.orgId, site.orgId)
                    )
                )
                .limit(1);
            req.userOrg = userOrgRole[0];
        }

        if (!req.userOrg || ownUserOrg(req)?.orgId !== site.orgId) {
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
            site.orgId
        );
        req.userOrgId = site.orgId;

        // Check role-based site access first (any of user's roles)
        const roleSiteAccess =
            (req.userOrgRoleIds?.length ?? 0) > 0
                ? await db
                      .select()
                      .from(roleSites)
                      .where(
                          and(
                              eq(roleSites.siteId, site.siteId),
                              inArray(roleSites.roleId, req.userOrgRoleIds!)
                          )
                      )
                      .limit(1)
                : [];

        if (roleSiteAccess.length > 0) {
            // User's role has access to the site
            return next();
        }

        // If role doesn't have access, check user-specific site access
        const userSiteAccess = await db
            .select()
            .from(userSites)
            .where(
                and(
                    eq(userSites.userId, userId),
                    eq(userSites.siteId, site.siteId)
                )
            )
            .limit(1);

        if (userSiteAccess.length > 0) {
            // User has direct access to the site
            return next();
        }

        // If we reach here, the user doesn't have access to the site
        return next(
            createHttpError(
                HttpCode.FORBIDDEN,
                "User does not have access to this site"
            )
        );
    } catch (error) {
        logger.error("Error verifying site access:", error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Error verifying site access"
            )
        );
    }
}

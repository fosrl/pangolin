import { Request, Response, NextFunction } from "express";
import {
    isOidcClientConfigured,
    OIDC_CLIENT_NOT_CONFIGURED_MESSAGE
} from "@server/lib/idp/oidcClientDefaults";
import { z } from "zod";
import { db, resources, targets } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { idp, idpOidcConfig, idpOrg } from "@server/db";
import { and, eq } from "drizzle-orm";
import { generateOidcRedirectUrl } from "@server/lib/idp/generateRedirectUrl";
import {
    buildOidcAuthorizationUrl,
    OIDC_STATE_COOKIE_NAME,
    OIDC_STATE_TTL_MS
} from "@server/lib/idp/buildOidcAuthorizationUrl";
import { build } from "@server/build";
import { isSubscribed } from "#dynamic/lib/isSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import config from "@server/lib/config";
import {
    ENTRA_DEVICE_LIST_SCOPE,
    isValidEntraDeviceName,
    rdpEntraRequestSchema,
    rdpEntraScope
} from "@server/lib/idp/entraRdp";

const paramsSchema = z
    .object({
        idpId: z.coerce.number<number>()
    })
    .strict();

const bodySchema = z.strictObject({
    redirectUrl: z.string(),
    // Microsoft Entra ID sign-in for browser RDP, started from its popup
    rdp: rdpEntraRequestSchema.optional()
});

const querySchema = z.object({
    orgId: z.string().optional() // check what actuall calls it
});

export type GenerateOidcUrlResponse = {
    redirectUrl: string;
};

export async function generateOidcUrl(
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

        const { idpId } = parsedParams.data;

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { redirectUrl: postAuthRedirectUrl, rdp } = parsedBody.data;

        const parsedQuery = querySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }

        let { orgId } = parsedQuery.data;

        if (rdp) {
            if (
                rdp.purpose === "token" &&
                !isValidEntraDeviceName(rdp.deviceName)
            ) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "Invalid Entra device name"
                    )
                );
            }

            // Only a browser RDP page served by this instance may receive tokens;
            // otherwise any site could trick a user into minting one for it.
            const originUrl = new URL(rdp.origin);
            rdp.origin = originUrl.origin;
            const [rdpResource] = await db
                .select({ orgId: resources.orgId })
                .from(resources)
                .innerJoin(
                    targets,
                    eq(targets.resourceId, resources.resourceId)
                )
                .where(
                    and(
                        eq(resources.fullDomain, originUrl.hostname),
                        eq(targets.mode, "rdp")
                    )
                )
                .limit(1);

            if (rdpResource) {
                orgId = rdpResource.orgId;
            } else if (
                // The dashboard may only list devices, for the resource settings.
                rdp.purpose !== "devices" ||
                rdp.origin !==
                    new URL(config.getRawConfig().app.dashboard_url!).origin ||
                !orgId
            ) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "Origin is not a browser RDP resource"
                    )
                );
            }
        }

        const [existingIdp] = await db
            .select()
            .from(idp)
            .innerJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId))
            .where(and(eq(idp.type, "oidc"), eq(idp.idpId, idpId)));

        if (!existingIdp) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "IdP not found for the organization"
                )
            );
        }

        if (orgId) {
            const [idpOrgLink] = await db
                .select()
                .from(idpOrg)
                .where(and(eq(idpOrg.idpId, idpId), eq(idpOrg.orgId, orgId)))
                .limit(1);

            if (!idpOrgLink) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "IdP not found for the organization"
                    )
                );
            }

            if (build === "saas") {
                const subscribed = await isSubscribed(
                    orgId,
                    tierMatrix.orgOidc
                );
                if (!subscribed) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            "This organization's current plan does not support this feature."
                        )
                    );
                }
            }
        }

        if (rdp && existingIdp.idpOidcConfig.variant !== "azure") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "IdP is not a Microsoft Entra ID provider"
                )
            );
        }

        if (!isOidcClientConfigured(existingIdp.idpOidcConfig)) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    OIDC_CLIENT_NOT_CONFIGURED_MESSAGE
                )
            );
        }

        // the RDP popup runs on the dashboard, not on the org's login page
        const redirectUrl = await generateOidcRedirectUrl(
            idpId,
            rdp ? undefined : orgId
        );
        const { url, stateJwt } = buildOidcAuthorizationUrl({
            existingIdp,
            redirectUrl,
            postAuthRedirectUrl,
            rdp,
            scopes: rdp && [
                rdp.purpose === "token"
                    ? rdpEntraScope(rdp.deviceName)
                    : ENTRA_DEVICE_LIST_SCOPE
            ]
        });

        res.cookie(OIDC_STATE_COOKIE_NAME, stateJwt, {
            path: "/",
            httpOnly: true,
            secure: req.protocol === "https",
            expires: new Date(Date.now() + OIDC_STATE_TTL_MS),
            sameSite: "lax"
        });

        return response<GenerateOidcUrlResponse>(res, {
            data: {
                redirectUrl: url.toString()
            },
            success: true,
            error: false,
            message: "Idp auth url generated",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

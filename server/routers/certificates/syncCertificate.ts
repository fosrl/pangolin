import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { pushCertUpdateToAffectedNewts } from "@server/lib/acmeCertSync";
import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import { fromError } from "zod-validation-error";
import { notifyTraefikConfigChanged } from "@server/lib/traefik/configUpdates";

const bodySchema = z.object({
    domain: z.string().min(1),
    domainId: z.string().nullable().optional().default(null),
    // older pops builds don't send this; treating their calls as new
    // certificates only costs the nodes an extra reload
    renewal: z.boolean().optional().default(false)
});

/**
 * pops calls this after it issues or renews a certificate, so the places
 * that serve it pick it up now instead of on their next poll.
 */
export async function syncCertificate(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsed.error).toString()
            )
        );
    }

    const { domain, domainId, renewal } = parsed.data;

    logger.debug(
        `syncCertificate: received ${renewal ? "renewed" : "new"} certificate for domain "${domain}" (domainId: ${domainId ?? "none"})`
    );

    // In pangolin cert mode a router stays out of the traefik config until
    // its certificate is valid, and every node loads the certificates of
    // resources no node routes yet, so all nodes pull a new certificate now.
    // A renewed one replaces a certificate that is still valid, so the
    // nodes pick it up on their regular renewal check.
    if (!renewal) {
        notifyTraefikConfigChanged("all", `certificate issued for ${domain}`);
    }

    try {
        await pushCertUpdateToAffectedNewts(domain, domainId, null, null);

        res.status(HttpCode.OK).json({
            data: null,
            success: true,
            error: false,
            message: `Certificate synced for domain "${domain}"`
        });
    } catch (err) {
        logger.error(
            `syncCertificate: error pushing cert update for domain "${domain}": ${err}`
        );
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to push certificate update to affected newts"
            )
        );
    }
}

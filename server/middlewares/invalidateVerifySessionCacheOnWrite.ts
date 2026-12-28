import type { NextFunction, Request, Response } from "express";
import {
    invalidateVerifySessionCache,
    type VerifySessionCacheScope
} from "@server/lib/verifySessionCache";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Root API keys pass the access middlewares without an org on the request,
// so for them the org or resource is taken from the path
const ORG_PATH = /\/org\/([^/?#]+)/;
const RESOURCE_PATH = /\/(?:public-)?resource\/(\d+)(?:[/?#]|$)/;

/**
 * After a successful write through the dashboard or integration API, drops
 * the verifySession reads of the org it was made in, on every node. Almost
 * anything an org admin changes can affect who reaches a resource (auth
 * settings, rules, redirects, roles, members, policies, login pages), so the
 * whole org is dropped rather than tracking which writes matter. Writes are
 * rare next to proxied requests, and a dropped entry costs one read.
 *
 * A write whose org can't be told (some root API key routes) sends nothing;
 * its change applies when the entries expire.
 */
export function invalidateVerifySessionCacheOnWrite(
    req: Request,
    res: Response,
    next: NextFunction
): void {
    if (READ_METHODS.has(req.method)) {
        return next();
    }

    res.on("finish", () => {
        if (res.statusCode >= 400) {
            return;
        }
        const scope = writeScope(req);
        if (scope) {
            void invalidateVerifySessionCache(scope);
        }
    });
    next();
}

export function writeScope(req: Request): VerifySessionCacheScope | null {
    // Unauthenticated writes (logins, resource password and pincode auth)
    // only create sessions; ending them is handled where sessions are deleted
    if (!req.user && !req.apiKey) {
        return null;
    }

    const orgId =
        req.userOrg?.orgId ??
        req.userOrgId ??
        req.apiKeyOrg?.orgId ??
        req.redirect?.orgId ??
        req.originalUrl.match(ORG_PATH)?.[1];
    if (orgId) {
        return { orgId: decodeURIComponent(orgId) };
    }

    const resourceId = req.originalUrl.match(RESOURCE_PATH)?.[1];
    if (resourceId) {
        return { resourceId: Number(resourceId) };
    }

    // A user's own account (name, email): forwarded in the identity headers
    if (req.user && !req.apiKey) {
        return { userId: req.user.userId };
    }

    return null;
}

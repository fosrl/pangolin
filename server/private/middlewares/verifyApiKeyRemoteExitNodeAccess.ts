/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { Request, Response, NextFunction } from "express";
import { db, exitNodeOrgs, remoteExitNodes, apiKeyOrg } from "@server/db";
import { and, eq } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { getFirstString } from "@server/lib/requestParams";
import { ownApiKeyOrg } from "@server/lib/requestAuthState";

export async function verifyApiKeyRemoteExitNodeAccess(
    req: Request,
    res: Response,
    next: NextFunction
) {
    try {
        const apiKey = req.apiKey;
        const orgId = getFirstString(req.params.orgId);
        const remoteExitNodeId =
            getFirstString(req.params.remoteExitNodeId) ||
            getFirstString(req.body?.remoteExitNodeId) ||
            getFirstString(req.query?.remoteExitNodeId);

        if (!apiKey) {
            return next(
                createHttpError(HttpCode.UNAUTHORIZED, "Key not authenticated")
            );
        }

        if (!orgId || !remoteExitNodeId) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Invalid organization or remote exit node ID"
                )
            );
        }

        // The handlers behind this middleware trust that the node belongs to
        // the org, so check membership even for root keys.
        const [row] = await db
            .select({ exitNodeOrgId: exitNodeOrgs.orgId })
            .from(remoteExitNodes)
            .innerJoin(
                exitNodeOrgs,
                and(
                    eq(exitNodeOrgs.exitNodeId, remoteExitNodes.exitNodeId),
                    eq(exitNodeOrgs.orgId, orgId)
                )
            )
            .where(eq(remoteExitNodes.remoteExitNodeId, remoteExitNodeId))
            .limit(1);

        if (!row) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Remote exit node with ID ${remoteExitNodeId} not found in organization ${orgId}`
                )
            );
        }

        if (apiKey.isRoot) {
            return next();
        }

        if (!ownApiKeyOrg(req)) {
            const apiKeyOrgRes = await db
                .select()
                .from(apiKeyOrg)
                .where(
                    and(
                        eq(apiKeyOrg.apiKeyId, apiKey.apiKeyId),
                        eq(apiKeyOrg.orgId, row.exitNodeOrgId)
                    )
                )
                .limit(1);
            req.apiKeyOrg = apiKeyOrgRes[0];
        }

        if (!req.apiKeyOrg || ownApiKeyOrg(req)?.orgId !== row.exitNodeOrgId) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Key does not have access to this organization"
                )
            );
        }

        return next();
    } catch (error) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Error verifying remote exit node access"
            )
        );
    }
}

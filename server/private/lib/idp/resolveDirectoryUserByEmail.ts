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

import { getIDPAPIProvider } from "#private/lib/idpAPI/providers";
import { isLicensedOrSubscribed } from "#private/lib/isLicencedOrSubscribed";
import type { Idp, IdpOidcConfig } from "@server/db";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { ResolveDirectoryUserResult } from "@server/lib/idp/resolveDirectoryUserByEmail";
import logger from "@server/logger";
import jmespath from "jmespath";

/**
 * Looks up the user with this email in the IdP's directory, to add them by
 * email when the IdP identifies users by a permanent ID. The username is
 * computed like directory sync does: the identifier path on `toClaims`.
 */
export async function resolveDirectoryUserByEmail(
    idpRes: { idp: Idp; idpOidcConfig: IdpOidcConfig },
    orgId: string,
    email: string
): Promise<ResolveDirectoryUserResult> {
    const provider = getIDPAPIProvider(idpRes);
    if (!provider || !idpRes.idp.apiIntegrationEnabled) {
        return {
            success: false,
            reason: "notAvailable",
            error: "Looking up users by email needs the identity provider's API integration to be turned on. Enter the user's ID instead."
        };
    }

    if (!(await isLicensedOrSubscribed(orgId, tierMatrix.idpAPIIntegration))) {
        return {
            success: false,
            reason: "notEntitled",
            error: "This organization's current plan does not include the identity provider API integration. Enter the user's ID instead."
        };
    }

    let directoryUser;
    try {
        directoryUser = await provider.findDirectoryUserByEmail(email);
    } catch (e) {
        logger.error(
            `IdP API: user lookup by email for IdP ${idpRes.idp.idpId} failed`,
            e
        );
        return {
            success: false,
            reason: "failed",
            error: `Could not look up the user in the directory: ${e instanceof Error ? e.message : String(e)}`
        };
    }

    if (!directoryUser) {
        return {
            success: false,
            reason: "notFound",
            error: `No user with the email ${email} was found in the directory`
        };
    }

    const identifier = jmespath.search(
        provider.toClaims(directoryUser),
        idpRes.idpOidcConfig.identifierPath
    );
    if (typeof identifier !== "string" || !identifier) {
        return {
            success: false,
            reason: "noIdentifier",
            error: `The directory user has no value at the identifier path "${idpRes.idpOidcConfig.identifierPath}". Enter the user's ID instead.`
        };
    }

    return {
        success: true,
        user: {
            // lowercased, same as login
            username: identifier.toLowerCase(),
            email: directoryUser.email,
            name: directoryUser.name,
            enabled: directoryUser.enabled
        }
    };
}

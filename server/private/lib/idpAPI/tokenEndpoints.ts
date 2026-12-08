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

// Directory sync sends credentials to these endpoints. Tenants can edit the
// stored URLs (service account key, IdP token URL), so they are never trusted
// as a destination: that would let a tenant make the server call any host, and
// send it the IdP's client secret.

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ENTRA_LOGIN_ORIGIN = "https://login.microsoftonline.com";

/** Throws unless the URL is on Microsoft's login host. */
export function assertEntraTokenUrl(tokenUrl: string): string {
    if (
        !URL.canParse(tokenUrl) ||
        new URL(tokenUrl).origin !== ENTRA_LOGIN_ORIGIN
    ) {
        throw new Error(
            `Directory sync: the identity provider's Token URL must start with ${ENTRA_LOGIN_ORIGIN}/`
        );
    }
    return new URL(tokenUrl).href;
}

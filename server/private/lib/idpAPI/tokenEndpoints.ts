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

import logger from "@server/logger";

// Directory sync sends credentials to these endpoints. Tenants can edit the
// stored URLs (service account key, IdP token URL), so they are never trusted
// as a destination: that would let a tenant make the server call any host, and
// send it the IdP's client secret.

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ENTRA_LOGIN_ORIGIN = "https://login.microsoftonline.com";

const ENTRA_GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";

let warnedAboutMock = false;

export function idpApiMockOrigin(): string | null {
    const value = process.env.IDP_API_MOCK_URL;
    if (process.env.ENVIRONMENT !== "dev" || !value) {
        return null;
    }
    if (!URL.canParse(value)) {
        throw new Error(`IDP_API_MOCK_URL is not a valid URL: ${value}`);
    }
    if (!warnedAboutMock) {
        warnedAboutMock = true;
        logger.warn(
            `IdP API: IDP_API_MOCK_URL is set, Entra directory calls go to ${value} instead of Microsoft`
        );
    }
    return new URL(value).origin;
}

export function entraGraphBaseUrl(): string {
    const mock = idpApiMockOrigin();
    return mock ? `${mock}/v1.0` : ENTRA_GRAPH_BASE_URL;
}

/**
 * Throws unless the URL is on Microsoft's login host. With `IDP_API_MOCK_URL`
 * set (development only), returns the same path on the fake server instead,
 * so the IdP keeps a real-looking Entra configuration.
 */
export function assertEntraTokenUrl(tokenUrl: string): string {
    if (
        !URL.canParse(tokenUrl) ||
        new URL(tokenUrl).origin !== ENTRA_LOGIN_ORIGIN
    ) {
        throw new Error(
            `Directory sync: the identity provider's Token URL must start with ${ENTRA_LOGIN_ORIGIN}/`
        );
    }
    const mock = idpApiMockOrigin();
    return mock
        ? new URL(new URL(tokenUrl).pathname, mock).href
        : new URL(tokenUrl).href;
}

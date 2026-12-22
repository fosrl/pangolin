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

import { z } from "zod";
import { OpenAPITags, registry } from "@server/openApi";

// OpenAPI entries for the org-scoped test sign-in link routes. The handlers
// are shared with the global IdP routes (server/routers/idp/testLinks.ts).

const idpParams = z.object({ orgId: z.string(), idpId: z.string() });
const linkParams = z.object({
    orgId: z.string(),
    idpId: z.string(),
    linkId: z.string()
});

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/idp/{idpId}/oidc/test-links",
    description:
        "Create a one-time test sign-in link for an organization's OIDC identity provider. Send the link to someone; when they sign in, the result (claims, and the roles they'd get in this organization) is recorded without signing them in.",
    tags: [OpenAPITags.OrgIdp],
    request: {
        params: idpParams,
        body: {
            content: {
                "application/json": {
                    schema: z.strictObject({
                        label: z.string().trim().max(100).optional()
                    })
                }
            }
        }
    },
    responses: {
        201: { description: "The link, its URL and when it expires." }
    }
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/idp/{idpId}/oidc/test-links",
    description:
        "List an organization identity provider's test sign-in links and their status.",
    tags: [OpenAPITags.OrgIdp],
    request: { params: idpParams },
    responses: { 200: { description: "Successful response" } }
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/idp/{idpId}/oidc/test-links/{linkId}",
    description:
        "Get a test sign-in link and, once someone has used it, its result.",
    tags: [OpenAPITags.OrgIdp],
    request: { params: linkParams },
    responses: { 200: { description: "Successful response" } }
});

registry.registerPath({
    method: "get",
    path: "/org/{orgId}/idp/{idpId}/oidc/test-results/latest",
    description:
        "Get the most recent completed test sign-in of an organization identity provider.",
    tags: [OpenAPITags.OrgIdp],
    request: { params: idpParams },
    responses: { 200: { description: "Successful response" } }
});

registry.registerPath({
    method: "delete",
    path: "/org/{orgId}/idp/{idpId}/oidc/test-links/{linkId}",
    description: "Delete a test sign-in link.",
    tags: [OpenAPITags.OrgIdp],
    request: { params: linkParams },
    responses: { 200: { description: "Successful response" } }
});

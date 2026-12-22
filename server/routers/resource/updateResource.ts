import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
    db,
    domainNamespaces,
    loginPage,
    resourceHeaderAuth,
    resourceHeaderAuthExtendedCompatibility,
    resourcePassword,
    resourcePincode,
    resourceRules,
    resourceWhitelist,
    roleResources,
    roles,
    Transaction,
    userResources
} from "@server/db";
import {
    domains,
    Org,
    orgDomains,
    orgs,
    Resource,
    resourcePolicies,
    resources
} from "@server/db";
import { eq, and, ne } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import config from "@server/lib/config";
import {
    tlsNameSchema,
    subdomainSchema,
    wildcardSubdomainSchema
} from "@server/lib/schemas";
import { registry } from "@server/openApi";
import { ResourceSchema } from "@server/routers/resource/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { OpenAPITags } from "@server/openApi";
import { createCertificate } from "@server/routers/certificates/createCertificate";
import {
    validateAndConstructDomain,
    checkWildcardDomainConflict
} from "@server/lib/domainUtils";
import { build } from "@server/build";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { TierFeature, tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    enforcePaidFields,
    hasUpdates,
    paidFeatureError,
    paidField
} from "@server/lib/billing/paidFields";
import { isSubscribed } from "#dynamic/lib/isSubscribed";
import { applyInlinePolicyFields } from "./inlinePolicyFields";
import {
    clearMtls,
    countMtlsCertificates,
    getResourceMtlsOwner,
    isMtlsEnabled
} from "@server/lib/mtls";
import { resourceModeSupportsMtls } from "@server/lib/mtlsModes";
import { checkReservedHost } from "@server/lib/reservedHosts";
import { invalidateResourceRequestLoggingCache } from "@server/lib/resourceRequestLogging";
import {
    getExitNodeScopeForResources,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";
import {
    ListenerChange,
    publishListenerChange,
    setRawResourceEnabled
} from "@server/lib/rawResourceListeners";

function notifyResourceUpdated(resourceId: number) {
    // targets, mode and attached redirects don't change here, so the nodes
    // serving the resource are the same before and after the update. One
    // that no node routes reaches every node, which also picks up a new
    // domain for its certificate.
    notifyTraefikConfigChanged(
        getExitNodeScopeForResources([resourceId]),
        `resource ${resourceId} updated`
    );
}

const updateResourceParamsSchema = z.strictObject({
    resourceId: z.coerce.number().int().positive()
});

const maintenancePage = {
    feature: TierFeature.MaintenancePage,
    label: "Maintenance page"
} as const;

// null detaches the policy, which is always allowed
const resourcePolicyIdField = () =>
    paidField(
        z
            .number()
            .nullable()
            .optional()
            .describe(
                "ID of the resource policy to apply to this resource. Set to null to remove the resource policy and fall back to the inline policy settings."
            ),
        {
            feature: TierFeature.ResourcePolicies,
            label: "Resource policies",
            off: [null]
        }
    );

const updateHttpResourceBodySchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        niceId: z
            .string()
            .min(1)
            .max(255)
            .regex(
                /^[a-zA-Z0-9-]+$/,
                "niceId can only contain letters, numbers, and dashes"
            )
            .optional(),
        subdomain: z.string().nullable().optional(),
        ssl: z.boolean().optional(),
        sso: z
            .boolean()
            .optional()
            .describe(
                "When no shared resource policy is assigned (resourcePolicyId is null), updates the resource's inline policy. When a shared policy is assigned, this value overrides the shared policy for this resource."
            ),
        blockAccess: z.boolean().optional(),
        emailWhitelistEnabled: z
            .boolean()
            .optional()
            .describe(
                "When no shared resource policy is assigned (resourcePolicyId is null), updates the resource's inline policy. When a shared policy is assigned, this value overrides the shared policy for this resource."
            ),
        applyRules: z
            .boolean()
            .optional()
            .describe(
                "When no shared resource policy is assigned (resourcePolicyId is null), updates the resource's inline policy. When a shared policy is assigned, this value overrides the shared policy for this resource."
            ),
        domainId: z.string().optional(),
        matchBaseDomain: paidField(
            z
                .boolean()
                .optional()
                .describe(
                    "For HTTP resources with a wildcard subdomain: also serve the host the wildcard sits under, so *.apps.example.com also matches apps.example.com."
                ),
            {
                feature: TierFeature.WildcardSubdomain,
                label: "Wildcard subdomains",
                off: [false, null]
            }
        ),
        enabled: z.boolean().optional(),
        stickySession: z.boolean().optional(),
        loadBalancingStrategy: z
            .enum(["wrr", "p2c", "hrw", "leasttime"])
            .optional()
            .describe(
                "How requests are distributed across targets: wrr (weighted round robin, default), p2c (power of two choices), hrw (highest random weight / client IP hashing), leasttime (lowest response time)."
            ),
        tlsServerName: z.string().nullable().optional(),
        setHostHeader: z.string().nullable().optional(),
        forwardIdentityHeaders: z
            .boolean()
            .optional()
            .describe(
                "Whether to forward the authenticated user's identity to the backend in the Remote-User, Remote-Email, Remote-Name, Remote-Role, and Remote-User-Id headers."
            ),
        skipToIdpId: z
            .int()
            .positive()
            .nullable()
            .optional()
            .describe(
                "When no shared resource policy is assigned (resourcePolicyId is null), updates the resource's inline policy. When a shared policy is assigned, this value overrides the shared policy for this resource."
            ),
        headers: z
            .array(z.strictObject({ name: z.string(), value: z.string() }))
            .nullable()
            .optional(), // deprecated alias for requestHeaders
        requestHeaders: z
            .array(z.strictObject({ name: z.string(), value: z.string() }))
            .nullable()
            .optional(),
        responseHeaders: z
            .array(z.strictObject({ name: z.string(), value: z.string() }))
            .nullable()
            .optional(),
        // Maintenance mode fields
        maintenanceModeEnabled: paidField(z.boolean().optional(), {
            ...maintenancePage,
            off: [false, null]
        }),
        maintenanceModeType: paidField(
            z.enum(["forced", "automatic"]).optional(),
            { ...maintenancePage, off: [null] }
        ),
        maintenanceTitle: paidField(z.string().max(255).nullable().optional(), {
            ...maintenancePage,
            off: [null]
        }),
        maintenanceMessage: paidField(
            z.string().max(2000).nullable().optional(),
            { ...maintenancePage, off: [null] }
        ),
        maintenanceEstimatedTime: paidField(
            z.string().max(100).nullable().optional(),
            { ...maintenancePage, off: [null] }
        ),
        mtlsEnabled: z
            .boolean()
            .optional()
            .describe(
                "Require clients to present a certificate signed by one of the resource's trusted CA certificates. Requires SSL and at least one CA certificate. When no shared resource policy is assigned (resourcePolicyId is null), updates the resource's inline policy. When a shared policy is assigned, this applies to this resource only if the shared policy does not enable mTLS itself."
            ),
        postAuthPath: z.string().nullable().optional(),
        requestLogging: z
            .boolean()
            .optional()
            .describe(
                "Whether to write HTTP request logs for this resource. Request analytics are built from these logs, so turning this off also removes the resource from analytics. Traefik's own access log is not affected."
            ),
        // SSH settings
        pamMode: z.enum(["passthrough", "push"]).optional(),
        authDaemonMode: z.enum(["site", "remote", "native"]).optional(),
        authDaemonPort: z.int().min(1).max(65535).nullable().optional(),
        // Inference settings
        allowAiTranslation: z
            .boolean()
            .optional()
            .describe(
                "For inference-mode resources: let the AI gateway serve client API formats an attached provider doesn't speak natively, by translating requests and responses."
            ),
        resourcePolicyId: resourcePolicyIdField()
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    })
    .refine(
        (data) => {
            if (data.subdomain) {
                return (
                    subdomainSchema.safeParse(data.subdomain).success ||
                    wildcardSubdomainSchema.safeParse(data.subdomain).success
                );
            }
            return true;
        },
        {
            error: "Invalid subdomain"
        }
    )
    .refine(
        (data) => {
            if (data.tlsServerName) {
                return tlsNameSchema.safeParse(data.tlsServerName).success;
            }
            return true;
        },
        {
            error: "Invalid TLS Server Name. Use domain name format, or save empty to remove the TLS Server Name."
        }
    )
    .refine(
        (data) => {
            if (data.setHostHeader) {
                return tlsNameSchema.safeParse(data.setHostHeader).success;
            }
            return true;
        },
        {
            error: "Invalid custom Host Header value. Use domain name format, or save empty to unset custom Host Header."
        }
    )
    .refine(
        (data) => {
            const validHeaderName = /^[a-zA-Z0-9!#$%&'*+\-.^_`|~]+$/;
            const allHeaders = [
                ...(data.headers ?? []),
                ...(data.requestHeaders ?? []),
                ...(data.responseHeaders ?? [])
            ];
            return allHeaders.every((h) => validHeaderName.test(h.name));
        },
        {
            error: "Header names may only contain valid HTTP token characters (letters, digits, and !#$%&'*+-.^_`|~)."
        }
    )
    .refine(
        (data) => {
            const validHeaderValue = /^[\t\x20-\x7E]*$/;
            const allHeaders = [
                ...(data.headers ?? []),
                ...(data.requestHeaders ?? []),
                ...(data.responseHeaders ?? [])
            ];
            return allHeaders.every((h) => validHeaderValue.test(h.value));
        },
        {
            error: "Header values may only contain printable ASCII characters and horizontal whitespace."
        }
    )
    .refine(
        (data) => {
            const templatePattern = /\{\{[^}]+\}\}/;
            const allHeaders = [
                ...(data.headers ?? []),
                ...(data.requestHeaders ?? []),
                ...(data.responseHeaders ?? [])
            ];
            return allHeaders.every(
                (h) =>
                    !templatePattern.test(h.name) &&
                    !templatePattern.test(h.value)
            );
        },
        {
            error: "Header names and values must not contain template expressions such as {{value}}."
        }
    );

export type UpdateResourceResponse = z.infer<typeof ResourceSchema>;

const updateRawResourceBodySchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        niceId: z.string().min(1).max(255).optional(),
        proxyPort: z.int().min(1).max(65535).optional(),
        stickySession: z.boolean().optional(),
        enabled: z.boolean().optional(),
        proxyProtocol: z.boolean().optional(),
        proxyProtocolVersion: z.int().min(1).optional(),
        resourcePolicyId: resourcePolicyIdField()
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    })
    .refine(
        (data) => {
            if (!config.getRawConfig().flags?.allow_raw_resources) {
                if (data.proxyPort !== undefined) {
                    return false;
                }
            }
            return true;
        },
        {
            error: "Cannot update proxyPort"
        }
    );

registry.registerPath({
    method: "post",
    path: "/resource/{resourceId}",
    description:
        "Update a resource. Policy fields (sso, mfa, pincode, password, whitelist) update the inline policy when no shared resource policy is assigned; when a shared policy is assigned those fields override the shared policy for this resource only.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: updateResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateHttpResourceBodySchema.and(
                        updateRawResourceBodySchema
                    )
                }
            }
        }
    },
    responses: createApiSuccessResponses(ResourceSchema)
});

registry.registerPath({
    method: "post",
    path: "/public-resource/{resourceId}",
    description:
        "Update a resource. Policy fields (sso, mfa, pincode, password, whitelist) update the inline policy when no shared resource policy is assigned; when a shared policy is assigned those fields override the shared policy for this resource only.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: updateResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateHttpResourceBodySchema.and(
                        updateRawResourceBodySchema
                    )
                }
            }
        }
    },
    responses: createApiSuccessResponses(ResourceSchema)
});

export async function updateResource(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = updateResourceParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { resourceId } = parsedParams.data;

        const [result] = await db
            .select()
            .from(resources)
            .where(eq(resources.resourceId, resourceId))
            .leftJoin(orgs, eq(resources.orgId, orgs.orgId));

        const resource = result.resources;
        const org = result.orgs;

        if (!resource || !org) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Resource with ID ${resourceId} not found`
                )
            );
        }

        if (
            ["http", "ssh", "rdp", "vnc", "inference"].includes(resource.mode)
        ) {
            // HANDLE UPDATING HTTP / BROWSER / INFERENCE RESOURCES
            return await updateHttpResource(
                {
                    req,
                    res,
                    next
                },
                {
                    resource,
                    org
                }
            );
        } else {
            // HANDLE UPDATING RAW TCP/UDP RESOURCES
            return await updateRawResource(
                {
                    req,
                    res,
                    next
                },
                {
                    resource,
                    org
                }
            );
        }
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

// a resource may only be assigned a shared (global) policy from its own org
async function getAssignableResourcePolicy(
    resourcePolicyId: number,
    orgId: string
) {
    const [policy] = await db
        .select()
        .from(resourcePolicies)
        .where(
            and(
                eq(resourcePolicies.resourcePolicyId, resourcePolicyId),
                eq(resourcePolicies.orgId, orgId),
                eq(resourcePolicies.scope, "global")
            )
        )
        .limit(1);

    return policy;
}

async function clearResourceSpecificSettings(
    resourceId: number,
    orgId: string,
    trx: Transaction | typeof db
) {
    const adminRole = await db
        .select()
        .from(roles)
        .where(and(eq(roles.isAdmin, true), eq(roles.orgId, orgId)))
        .limit(1);

    if (adminRole.length === 0) {
        throw new Error(`Admin role not found for org ${orgId}`);
    }
    // remove the resource specific pincode, password, header auth, rules, whitelist entries and mTLS so that the resource will fall back to the policy settings
    await Promise.all([
        trx
            .delete(resourcePassword)
            .where(eq(resourcePassword.resourceId, resourceId)),
        trx
            .delete(resourcePincode)
            .where(eq(resourcePincode.resourceId, resourceId)),
        trx
            .delete(resourceHeaderAuth)
            .where(eq(resourceHeaderAuth.resourceId, resourceId)),
        trx
            .delete(resourceHeaderAuthExtendedCompatibility)
            .where(
                eq(
                    resourceHeaderAuthExtendedCompatibility.resourceId,
                    resourceId
                )
            ),
        trx
            .delete(resourceWhitelist)
            .where(eq(resourceWhitelist.resourceId, resourceId)),
        trx
            .delete(resourceRules)
            .where(eq(resourceRules.resourceId, resourceId)),
        clearMtls({ type: "resource", resourceId }, trx),
        // delete the roles and the users as well
        trx
            .delete(userResources)
            .where(eq(userResources.resourceId, resourceId)),
        // except the admin role
        trx
            .delete(roleResources)
            .where(
                and(
                    eq(roleResources.resourceId, resourceId),
                    ne(roleResources.roleId, adminRole[0].roleId)
                )
            )
    ]);
}

async function updateHttpResource(
    route: {
        req: Request;
        res: Response;
        next: NextFunction;
    },
    meta: {
        resource: Resource;
        org: Org;
    }
) {
    const { next, req, res } = route;
    const { resource, org } = meta;

    const parsedBody = updateHttpResourceBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const updateData = parsedBody.data;

    // refuses paid fields the org isn't licensed for (403 naming the
    // feature) and drops the ones sent unchanged
    const paidError = await enforcePaidFields(
        resource.orgId,
        updateData as Record<string, unknown>,
        updateHttpResourceBodySchema,
        resource
    );
    if (paidError) return next(paidError);

    if (updateData.resourcePolicyId != null) {
        const existingPolicy = await getAssignableResourcePolicy(
            updateData.resourcePolicyId,
            resource.orgId
        );

        if (!existingPolicy) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Resource policy with ID ${updateData.resourcePolicyId} not found`
                )
            );
        }
    }

    const mtlsOwner = getResourceMtlsOwner(resource);
    const effectiveSsl = updateData.ssl ?? resource.ssl;
    const effectiveMtlsEnabled =
        updateData.mtlsEnabled ?? (await isMtlsEnabled(mtlsOwner));

    if (updateData.mtlsEnabled === true) {
        if (!resourceModeSupportsMtls(resource.mode)) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "mTLS is not supported on TCP/UDP resources."
                )
            );
        }

        if ((await countMtlsCertificates(mtlsOwner)) === 0) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Add at least one trusted CA certificate before enabling mTLS."
                )
            );
        }
    }

    if (effectiveMtlsEnabled && !effectiveSsl) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "mTLS requires SSL to be enabled for this resource. Disable mTLS before turning SSL off."
            )
        );
    }

    // catch when the resource policy changes or gets cleared
    if (
        updateData.resourcePolicyId !== undefined &&
        resource.resourcePolicyId !== updateData.resourcePolicyId
    ) {
        await clearResourceSpecificSettings(
            resource.resourceId,
            resource.orgId,
            db
        );
    }

    if (updateData.niceId) {
        const [existingResource] = await db
            .select()
            .from(resources)
            .where(
                and(
                    eq(resources.niceId, updateData.niceId),
                    eq(resources.orgId, resource.orgId),
                    ne(resources.resourceId, resource.resourceId) // exclude the current resource from the search
                )
            )
            .limit(1);

        if (existingResource) {
            return next(
                createHttpError(
                    HttpCode.CONFLICT,
                    `A resource with niceId "${updateData.niceId}" already exists`
                )
            );
        }
    }

    if (updateData.allowAiTranslation && resource.mode !== "inference") {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "AI translation can only be enabled on inference-mode resources"
            )
        );
    }

    // Wildcard subdomains are not allowed for inference-mode resources
    if (
        resource.mode === "inference" &&
        updateData.subdomain &&
        updateData.subdomain.includes("*")
    ) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "Wildcard subdomains are not supported for inference-mode resources."
            )
        );
    }

    // Wildcard subdomains are a paid feature
    if (updateData.subdomain && updateData.subdomain.includes("*")) {
        const isWildcardLicensed = await isLicensedOrSubscribed(
            resource.orgId,
            tierMatrix[TierFeature.WildcardSubdomain]
        );
        if (!isWildcardLicensed) {
            return next(paidFeatureError("Wildcard subdomains"));
        }
    }

    if (updateData.matchBaseDomain) {
        if (resource.mode !== "http") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Matching the base domain is only supported on HTTP resources."
                )
            );
        }
    }

    if (updateData.domainId) {
        const domainId = updateData.domainId;

        if (
            build == "saas" &&
            !isSubscribed(resource.orgId, tierMatrix.domainNamespaces)
        ) {
            // grandfather in existing users
            const lastAllowedDate = new Date("2026-04-13");
            const userCreatedDate = new Date(
                req.user?.dateCreated || new Date()
            );
            if (userCreatedDate > lastAllowedDate) {
                // check if this domain id is a namespace domain and if so, reject
                const domain = await db
                    .select()
                    .from(domainNamespaces)
                    .where(eq(domainNamespaces.domainId, domainId))
                    .limit(1);

                if (domain.length > 0) {
                    return next(paidFeatureError("Custom domain namespaces"));
                }
            }
        }

        // Validate domain and construct full domain
        const domainResult = await validateAndConstructDomain(
            domainId,
            resource.orgId,
            updateData.subdomain
        );

        if (!domainResult.success) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, domainResult.error)
            );
        }

        const {
            fullDomain,
            subdomain: finalSubdomain,
            wildcard
        } = domainResult;

        logger.debug(`Full domain: ${fullDomain}`);

        if (updateData.matchBaseDomain && !wildcard) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Matching the base domain requires a wildcard subdomain."
                )
            );
        }

        // A resource moving off a wildcard has no base host left to match
        const matchBaseDomain =
            wildcard &&
            (updateData.matchBaseDomain ?? resource.matchBaseDomain);
        updateData.matchBaseDomain = matchBaseDomain;

        if (fullDomain) {
            // The full domain must be unique across every org. Inference
            // resources may share a full domain with each other, but any
            // other resource conflicts with every existing resource on that
            // domain. mode isn't updatable here, so `resource.mode` reflects
            // the resource's actual (unchanging) routing category.
            const [existingDomain] = await db
                .select()
                .from(resources)
                .where(
                    and(
                        eq(resources.fullDomain, fullDomain),
                        ne(resources.resourceId, resource.resourceId),
                        resource.mode === "inference"
                            ? ne(resources.mode, "inference")
                            : undefined
                    )
                )
                .limit(1);

            if (existingDomain) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        "Resource with that domain already exists"
                    )
                );
            }

            const wildcardConflict = await checkWildcardDomainConflict(
                fullDomain,
                resource.resourceId,
                matchBaseDomain
            );
            if (wildcardConflict.conflict) {
                return next(
                    createHttpError(HttpCode.CONFLICT, wildcardConflict.message)
                );
            }

            // Dashboard host and login page domains are reserved
            const reservedHostError = await checkReservedHost(
                fullDomain,
                db,
                matchBaseDomain
            );
            if (reservedHostError) {
                return next(
                    createHttpError(HttpCode.CONFLICT, reservedHostError)
                );
            }
        }

        // update the full domain if it has changed
        if (fullDomain && fullDomain !== resource.fullDomain) {
            await db
                .update(resources)
                .set({ fullDomain, wildcard })
                .where(eq(resources.resourceId, resource.resourceId));
        }

        // Update the subdomain in the update data
        updateData.subdomain = finalSubdomain;

        await createCertificate(domainId, fullDomain, db);
    } else if (updateData.matchBaseDomain) {
        if (!resource.wildcard || !resource.fullDomain) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Matching the base domain requires a wildcard subdomain."
                )
            );
        }

        const wildcardConflict = await checkWildcardDomainConflict(
            resource.fullDomain,
            resource.resourceId,
            true
        );
        if (wildcardConflict.conflict) {
            return next(
                createHttpError(HttpCode.CONFLICT, wildcardConflict.message)
            );
        }
    }

    let requestHeaders = undefined;
    const mergedRequestHeaders = [
        ...(updateData.headers ?? []),
        ...(updateData.requestHeaders ?? [])
    ];
    if (
        updateData.headers !== undefined ||
        updateData.requestHeaders !== undefined
    ) {
        requestHeaders =
            mergedRequestHeaders.length > 0
                ? JSON.stringify(mergedRequestHeaders)
                : null;
    }

    let responseHeaders = undefined;
    if (updateData.responseHeaders) {
        responseHeaders = JSON.stringify(updateData.responseHeaders);
    } else if (updateData.responseHeaders === null) {
        responseHeaders = null;
    }

    updateData.headers = undefined;
    updateData.requestHeaders = undefined;
    updateData.responseHeaders = undefined;

    const isInlinePolicy =
        resource.resourcePolicyId === null &&
        resource.defaultResourcePolicyId !== null;

    if (isInlinePolicy) {
        const policyId = resource.defaultResourcePolicyId!;
        const {
            sso,
            emailWhitelistEnabled,
            applyRules,
            skipToIdpId,
            mtlsEnabled,
            ...resourceOnlyDataRest
        } = updateData;

        const resourceOnlyData = {
            ...resourceOnlyDataRest,
            sso: null, // reset these because they are controlled by the inline policy
            emailWhitelistEnabled: null,
            applyRules: null,
            skipToIdpId: null
        };

        const policyUpdate: Record<string, unknown> = {};
        if (sso !== undefined) policyUpdate.sso = sso;
        if (emailWhitelistEnabled !== undefined)
            policyUpdate.emailWhitelistEnabled = emailWhitelistEnabled;
        if (applyRules !== undefined) policyUpdate.applyRules = applyRules;
        if (skipToIdpId !== undefined) policyUpdate.idpId = skipToIdpId;
        if (mtlsEnabled !== undefined) policyUpdate.mtlsEnabled = mtlsEnabled;

        if (Object.keys(policyUpdate).length > 0) {
            await db
                .update(resourcePolicies)
                .set(policyUpdate)
                .where(eq(resourcePolicies.resourcePolicyId, policyId));
        }

        const [inlinePolicy] = await db
            .select()
            .from(resourcePolicies)
            .where(eq(resourcePolicies.resourcePolicyId, policyId))
            .limit(1);

        const updatedResource = await db
            .update(resources)
            .set({ ...resourceOnlyData, requestHeaders, responseHeaders })
            .where(eq(resources.resourceId, resource.resourceId))
            .returning();

        if (updateData.requestLogging !== undefined) {
            await invalidateResourceRequestLoggingCache(resource.resourceId);
        }

        if (updatedResource.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Resource with ID ${resource.resourceId} not found`
                )
            );
        }

        notifyResourceUpdated(resource.resourceId);

        return response<UpdateResourceResponse>(res, {
            data: applyInlinePolicyFields(updatedResource[0], inlinePolicy),
            success: true,
            error: false,
            message: "HTTP resource updated successfully",
            status: HttpCode.OK
        });
    }

    const resourceUpdate = { ...updateData, requestHeaders, responseHeaders };
    // nothing left to change (e.g. paid fields sent unchanged): a no-op, not
    // an empty UPDATE
    const updatedResource = hasUpdates(resourceUpdate)
        ? await db
              .update(resources)
              .set(resourceUpdate)
              .where(eq(resources.resourceId, resource.resourceId))
              .returning()
        : await db
              .select()
              .from(resources)
              .where(eq(resources.resourceId, resource.resourceId))
              .limit(1);

    if (updateData.requestLogging !== undefined) {
        await invalidateResourceRequestLoggingCache(resource.resourceId);
    }

    if (updatedResource.length === 0) {
        return next(
            createHttpError(
                HttpCode.NOT_FOUND,
                `Resource with ID ${resource.resourceId} not found`
            )
        );
    }

    notifyResourceUpdated(resource.resourceId);

    return response<UpdateResourceResponse>(res, {
        data: updatedResource[0],
        success: true,
        error: false,
        message: "HTTP resource updated successfully",
        status: HttpCode.OK
    });
}

async function updateRawResource(
    route: {
        req: Request;
        res: Response;
        next: NextFunction;
    },
    meta: {
        resource: Resource;
        org: Org;
    }
) {
    const { next, req, res } = route;
    const { resource } = meta;

    const parsedBody = updateRawResourceBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const updateData = parsedBody.data;
    let updatedResource: Resource | null = null;
    let listenerChange: ListenerChange | undefined;

    const paidError = await enforcePaidFields(
        resource.orgId,
        updateData as Record<string, unknown>,
        updateRawResourceBodySchema,
        resource
    );
    if (paidError) return next(paidError);

    if (updateData.resourcePolicyId != null) {
        const existingPolicy = await getAssignableResourcePolicy(
            updateData.resourcePolicyId,
            resource.orgId
        );

        if (!existingPolicy) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Resource policy with ID ${updateData.resourcePolicyId} not found`
                )
            );
        }
    }

    const [existingResource] = await db
        .select()
        .from(resources)
        .where(eq(resources.resourceId, resource.resourceId))
        .limit(1);

    await db.transaction(async (trx) => {
        if (updateData.niceId) {
            const [existingResourceConflict] = await trx
                .select()
                .from(resources)
                .where(
                    and(
                        eq(resources.niceId, updateData.niceId),
                        eq(resources.orgId, resource.orgId)
                    )
                );

            if (
                existingResourceConflict &&
                existingResourceConflict.resourceId !== resource.resourceId
            ) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        `A resource with niceId "${updateData.niceId}" already exists`
                    )
                );
            }
        }

        await clearResourceSpecificSettings(
            resource.resourceId,
            resource.orgId,
            trx
        ); // none of these are supported on raw resources

        // before the update below, which would hide whether it flipped
        if (updateData.enabled !== undefined) {
            listenerChange = await setRawResourceEnabled(
                trx,
                resource.resourceId,
                updateData.enabled
            );
        }

        // we should make sure sso, emailWhitelistEnabled, and applyRules are null because this is a raw resource
        const realUpdateData = {
            ...updateData,
            sso: null,
            emailWhitelistEnabled: null,
            applyRules: null,
            skipToIdpId: null
        };

        [updatedResource] = await trx
            .update(resources)
            .set(realUpdateData)
            .where(eq(resources.resourceId, resource.resourceId))
            .returning();
    });

    if (!updatedResource) {
        return next(
            createHttpError(
                HttpCode.NOT_FOUND,
                `Resource with ID ${resource.resourceId} not found`
            )
        );
    }

    if (listenerChange) {
        await publishListenerChange(listenerChange);
    }

    notifyResourceUpdated(resource.resourceId);

    return response<UpdateResourceResponse>(res, {
        data: updatedResource,
        success: true,
        error: false,
        message: "Non-http Resource updated successfully",
        status: HttpCode.OK
    });
}

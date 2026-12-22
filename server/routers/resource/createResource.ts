import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { build } from "@server/build";
import {
    db,
    loginPage,
    orgs,
    Resource,
    resources,
    resourcePolicies,
    roleResources,
    rolePolicies,
    roles,
    userPolicies,
    userResources,
    domainNamespaces
} from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import { eq, and, ne } from "drizzle-orm";
import { fromError } from "zod-validation-error";
import logger from "@server/logger";
import { subdomainSchema, wildcardSubdomainSchema } from "@server/lib/schemas";
import config from "@server/lib/config";
import { OpenAPITags, registry } from "@server/openApi";
import { ResourceSchema } from "@server/routers/resource/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { createCertificate } from "@server/routers/certificates";
import {
    validateAndConstructDomain,
    checkWildcardDomainConflict
} from "@server/lib/domainUtils";
import { isSubscribed } from "#dynamic/lib/isSubscribed";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    getUniqueResourceName,
    getUniqueResourcePolicyName
} from "@server/db/names";
import { usageService } from "@server/lib/billing/usageService";
import { LimitId } from "@server/lib/billing";
import {
    isInferenceFieldsError,
    resolveProviderAttachments,
    resourceAiProviderAttachmentSchema,
    setPublicResourceAiProviders,
    type ResourceAiProviderAttachment
} from "@server/lib/aiInferenceResource";
import { checkReservedHost } from "@server/lib/reservedHosts";
import {
    getExitNodeScopeForResources,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";

const createResourceParamsSchema = z.strictObject({
    orgId: z.string()
});

function resolveModeFromLegacyFields(data: {
    mode?: "http" | "ssh" | "rdp" | "vnc" | "tcp" | "udp" | "inference";
    http?: boolean;
    protocol?: "tcp" | "udp";
}): {
    mode?: "http" | "ssh" | "rdp" | "vnc" | "tcp" | "udp" | "inference";
    error?: string;
} {
    if (data.mode) {
        return { mode: data.mode };
    }

    if (typeof data.http === "boolean" && data.protocol) {
        if (data.http && data.protocol === "tcp") {
            return { mode: "http" };
        }
        if (!data.http && data.protocol === "tcp") {
            return { mode: "tcp" };
        }
        if (!data.http && data.protocol === "udp") {
            return { mode: "udp" };
        }
        return {
            error: "Invalid deprecated http/protocol combination"
        };
    }

    return { mode: undefined };
}

const createHttpResourceSchema = z
    .strictObject({
        name: z.string().min(1).max(255),
        subdomain: z.string().nullable().optional(),
        http: z.boolean().optional().openapi({
            deprecated: true,
            description:
                "Deprecated. Use `mode` instead. Legacy compatibility only."
        }),
        protocol: z.enum(["tcp", "udp"]).optional().openapi({
            deprecated: true,
            description:
                "Deprecated. Use `mode` instead. Legacy compatibility only."
        }),
        domainId: z.string(),
        matchBaseDomain: z
            .boolean()
            .optional()
            .describe(
                "For HTTP resources with a wildcard subdomain: also serve the host the wildcard sits under, so *.apps.example.com also matches apps.example.com."
            ),
        stickySession: z.boolean().optional(),
        postAuthPath: z.string().nullable().optional(),
        requestLogging: z
            .boolean()
            .optional()
            .describe(
                "Whether to write HTTP request logs for this resource (default true). Request analytics are built from these logs. Traefik's own access log is not affected."
            ),
        mode: z
            .enum(["http", "ssh", "rdp", "vnc", "tcp", "udp", "inference"])
            .optional(),
        // SSH Settings
        pamMode: z.enum(["passthrough", "push"]).optional(),
        authDaemonPort: z.int().positive().optional(),
        authDaemonMode: z.enum(["site", "remote", "native"]).optional(),
        // RDP settings
        rdpEntraDeviceId: z
            .guid()
            .optional()
            .describe(
                "For rdp-mode resources: Microsoft Entra device ID of the host, used for sign-in with Microsoft Entra ID."
            ),
        rdpSignInMethods: z
            .enum(["both", "entra", "password"])
            .optional()
            .describe(
                "For rdp-mode resources: sign-in methods offered on the browser RDP page. Both are offered when omitted."
            ),
        // Inference settings
        aiProviders: z
            .array(resourceAiProviderAttachmentSchema)
            .optional()
            .describe(
                "For inference-mode resources: AI providers to attach. Providers are attached in inherit mode, using each provider's own allow/block lists. Effective allow model keys must be unique across attached providers."
            ),
        allowAiTranslation: z
            .boolean()
            .optional()
            .describe(
                "For inference-mode resources: let the AI gateway serve client API formats an attached provider doesn't speak natively, by translating requests and responses."
            )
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
    );

const createRawResourceSchema = z
    .strictObject({
        name: z.string().min(1).max(255),
        http: z.boolean().optional().openapi({
            deprecated: true,
            description:
                "Deprecated. Use `mode` instead. Legacy compatibility only."
        }),
        protocol: z.enum(["tcp", "udp"]).optional().openapi({
            deprecated: true,
            description:
                "Deprecated. Use `mode` instead. Legacy compatibility only."
        }),
        mode: z.enum(["tcp", "udp"]).optional(),
        proxyPort: z.int().min(1).max(65535)
        // enableProxy: z.boolean().default(true) // always true now
    })
    .refine(
        (data) => {
            const resolved = resolveModeFromLegacyFields(data);
            if (resolved.error || !resolved.mode) {
                return false;
            }

            if (!config.getRawConfig().flags?.allow_raw_resources) {
                if (data.proxyPort !== undefined) {
                    return false;
                }
            }
            return true;
        },
        {
            error: "Raw resources are not allowed"
        }
    );

export type CreateResourceResponse = z.infer<typeof ResourceSchema>;

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/resource",
    description: "Create a resource.",
    tags: [OpenAPITags.PublicResourceLegacy],
    request: {
        params: createResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: createHttpResourceSchema.or(createRawResourceSchema)
                }
            }
        }
    },
    responses: createApiSuccessResponses(ResourceSchema, 201)
});

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/public-resource",
    description: "Create a resource.",
    tags: [OpenAPITags.PublicResource],
    request: {
        params: createResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: createHttpResourceSchema.or(createRawResourceSchema)
                }
            }
        }
    },
    responses: createApiSuccessResponses(ResourceSchema, 201)
});

export async function createResource(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        // Validate request params
        const parsedParams = createResourceParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;

        if (
            req.user &&
            (!req.userOrgRoleIds || req.userOrgRoleIds.length === 0)
        ) {
            return next(
                createHttpError(HttpCode.FORBIDDEN, "User does not have a role")
            );
        }

        // get the org
        const org = await db
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, orgId))
            .limit(1);

        if (org.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Organization with ID ${orgId} not found`
                )
            );
        }

        const resolvedMode = resolveModeFromLegacyFields(req.body);
        if (resolvedMode.error) {
            return next(
                createHttpError(HttpCode.BAD_REQUEST, resolvedMode.error)
            );
        }

        if (resolvedMode.mode) {
            req.body.mode = resolvedMode.mode;
        }

        if (build == "saas") {
            const usage = await usageService.getUsage(
                orgId,
                LimitId.PUBLIC_RESOURCES
            );
            if (!usage) {
                return next(
                    createHttpError(
                        HttpCode.NOT_FOUND,
                        "No usage data found for this organization"
                    )
                );
            }
            const rejectResource = await usageService.checkLimitSet(
                orgId,

                LimitId.PUBLIC_RESOURCES,
                {
                    ...usage,
                    instantaneousValue: (usage.instantaneousValue || 0) + 1
                } // We need to add one to know if we are violating the limit
            );
            if (rejectResource) {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "Public resource limit exceeded. Please upgrade your plan."
                    )
                );
            }
        }

        if (typeof req.body.proxyPort === "number") {
            if (
                !config.getRawConfig().flags?.allow_raw_resources &&
                build == "oss"
            ) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "Raw resources are not allowed"
                    )
                );
            }
            return await createRawResource({ req, res, next }, { orgId });
        }

        if (req.body.mode) {
            return await createHttpResource({ req, res, next }, { orgId });
        } else {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "mode is required when deprecated fields are not provided"
                )
            );
        }
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

async function createHttpResource(
    route: {
        req: Request;
        res: Response;
        next: NextFunction;
    },
    meta: {
        orgId: string;
    }
) {
    const { req, res, next } = route;
    const { orgId } = meta;

    const parsedBody = createHttpResourceSchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const {
        name,
        domainId,
        postAuthPath,
        mode,
        authDaemonPort,
        authDaemonMode,
        pamMode,
        requestLogging,
        aiProviders: aiProviderInputs,
        allowAiTranslation,
        rdpEntraDeviceId,
        rdpSignInMethods
    } = parsedBody.data;
    const subdomain = parsedBody.data.subdomain;
    const stickySession = parsedBody.data.stickySession;
    const matchBaseDomain = parsedBody.data.matchBaseDomain ?? false;

    const effectiveMode = mode ?? "http";

    let providerAttachments: ResourceAiProviderAttachment[] = [];
    if (effectiveMode === "inference") {
        // A new resource has no model selections yet, so providers always start
        // in inherit mode; select can be enabled afterwards.
        const resolved = await resolveProviderAttachments({
            orgId,
            attachments: (aiProviderInputs ?? []).map((p) => ({
                providerId: p.providerId,
                accessMode: "inherit" as const,
                enabled: true as const
            })),
            requireAtLeastOne: false
        });
        if (isInferenceFieldsError(resolved)) {
            return next(createHttpError(HttpCode.BAD_REQUEST, resolved.error));
        }
        providerAttachments = resolved;
    } else if (aiProviderInputs && aiProviderInputs.length > 0) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "AI providers can only be attached to inference-mode resources"
            )
        );
    }

    if (allowAiTranslation && effectiveMode !== "inference") {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "AI translation can only be enabled on inference-mode resources"
            )
        );
    }

    // Wildcard subdomains are not allowed for inference-mode resources
    if (effectiveMode === "inference" && subdomain && subdomain.includes("*")) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "Wildcard subdomains are not supported for inference-mode resources."
            )
        );
    }

    // Wildcard subdomains are a paid feature
    if (subdomain && subdomain.includes("*")) {
        const isLicensed = await isLicensedOrSubscribed(
            orgId,
            tierMatrix.wildcardSubdomain
        );
        if (!isLicensed) {
            return next(
                createHttpError(
                    HttpCode.FORBIDDEN,
                    "Wildcard subdomains are not supported on your current plan. Please upgrade to access this feature."
                )
            );
        }
    }

    if (build == "saas" && !isSubscribed(orgId!, tierMatrix.domainNamespaces)) {
        // grandfather in existing users
        const lastAllowedDate = new Date("2026-04-13");
        const userCreatedDate = new Date(req.user?.dateCreated || new Date());
        if (userCreatedDate > lastAllowedDate) {
            // check if this domain id is a namespace domain and if so, reject
            const domain = await db
                .select()
                .from(domainNamespaces)
                .where(eq(domainNamespaces.domainId, domainId))
                .limit(1);

            if (domain.length > 0) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "Your current subscription does not support custom domain namespaces. Please upgrade to access this feature."
                    )
                );
            }
        }
    }

    // Validate domain and construct full domain
    const domainResult = await validateAndConstructDomain(
        domainId,
        orgId,
        subdomain
    );

    if (!domainResult.success) {
        return next(createHttpError(HttpCode.BAD_REQUEST, domainResult.error));
    }

    const { fullDomain, subdomain: finalSubdomain, wildcard } = domainResult;

    logger.debug(`Full domain: ${fullDomain}`);

    if (matchBaseDomain && effectiveMode !== "http") {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "Matching the base domain is only supported on HTTP resources."
            )
        );
    }

    if (matchBaseDomain && !wildcard) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "Matching the base domain requires a wildcard subdomain."
            )
        );
    }

    // make sure the full domain is unique across every org. Inference
    // resources may share a full domain with each other, but any other
    // resource conflicts with every existing resource on that domain.
    const existingResource = await db
        .select()
        .from(resources)
        .where(
            and(
                eq(resources.fullDomain, fullDomain),
                effectiveMode === "inference"
                    ? ne(resources.mode, "inference")
                    : undefined
            )
        );

    if (existingResource.length > 0) {
        return next(
            createHttpError(
                HttpCode.CONFLICT,
                "Resource with that domain already exists"
            )
        );
    }

    const wildcardConflict = await checkWildcardDomainConflict(
        fullDomain,
        undefined,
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
        return next(createHttpError(HttpCode.CONFLICT, reservedHostError));
    }

    let resource: Resource | undefined;

    const niceId = await getUniqueResourceName(orgId);
    const policyNiceId = await getUniqueResourcePolicyName(orgId);

    await db.transaction(async (trx) => {
        const adminRole = await trx
            .select()
            .from(roles)
            .where(and(eq(roles.isAdmin, true), eq(roles.orgId, orgId)))
            .limit(1);

        if (adminRole.length === 0) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, `Admin role not found`)
            );
        }

        const [defaultPolicy] = await trx
            .insert(resourcePolicies)
            .values({
                niceId: policyNiceId,
                orgId,
                name: `default policy for ${niceId}`,
                sso: true,
                scope: "resource"
            })
            .returning();

        // make this policy visible by the admin role
        await trx.insert(rolePolicies).values({
            roleId: adminRole[0].roleId,
            resourcePolicyId: defaultPolicy.resourcePolicyId
        });

        // make this policy visible by the current user
        if (req.user && !req.userOrgRoleIds?.includes(adminRole[0].roleId)) {
            await trx.insert(userPolicies).values({
                userId: req.user?.userId!,
                resourcePolicyId: defaultPolicy.resourcePolicyId
            });
        }

        const newResource = await trx
            .insert(resources)
            .values({
                niceId,
                fullDomain,
                domainId,
                orgId,
                name,
                subdomain: finalSubdomain,
                mode: effectiveMode,
                pamMode: pamMode,
                authDaemonMode: authDaemonMode,
                authDaemonPort: authDaemonPort,
                rdpEntraDeviceId: rdpEntraDeviceId,
                rdpSignInMethods: rdpSignInMethods,
                ssl: true,
                stickySession: stickySession,
                postAuthPath: postAuthPath,
                requestLogging: requestLogging ?? true,
                allowAiTranslation:
                    effectiveMode === "inference"
                        ? (allowAiTranslation ?? false)
                        : false,
                wildcard,
                matchBaseDomain,
                health: "unknown",
                defaultResourcePolicyId: defaultPolicy.resourcePolicyId
            })
            .returning();

        if (providerAttachments.length > 0) {
            await setPublicResourceAiProviders(
                newResource[0].resourceId,
                providerAttachments,
                trx
            );
        }

        await trx.insert(roleResources).values({
            roleId: adminRole[0].roleId,
            resourceId: newResource[0].resourceId
        });

        if (req.user && !req.userOrgRoleIds?.includes(adminRole[0].roleId)) {
            // make sure the user can access the resource
            await trx.insert(userResources).values({
                userId: req.user?.userId!,
                resourceId: newResource[0].resourceId
            });
        }

        resource = newResource[0];

        await usageService.add(orgId, LimitId.PUBLIC_RESOURCES, 1, trx);
    });

    if (!resource) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to create resource"
            )
        );
    }

    await createCertificate(domainId, fullDomain, db);

    // a new resource has no targets yet, so no node routes it: once it has
    // a valid certificate every node loads it, and inference resources are
    // served everywhere
    notifyTraefikConfigChanged(
        getExitNodeScopeForResources([resource.resourceId]),
        `resource ${resource.resourceId} created`
    );

    return response<CreateResourceResponse>(res, {
        data: resource,
        success: true,
        error: false,
        message: "Http resource created successfully",
        status: HttpCode.CREATED
    });
}

async function createRawResource(
    route: {
        req: Request;
        res: Response;
        next: NextFunction;
    },
    meta: {
        orgId: string;
    }
) {
    const { req, res, next } = route;
    const { orgId } = meta;

    const parsedBody = createRawResourceSchema.safeParse(req.body);
    if (!parsedBody.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsedBody.error).toString()
            )
        );
    }

    const { name, proxyPort } = parsedBody.data;
    const resolvedMode = resolveModeFromLegacyFields(parsedBody.data);
    if (resolvedMode.error || !resolvedMode.mode) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                resolvedMode.error ||
                    "mode is required when deprecated fields are not provided"
            )
        );
    }

    let resource: Resource | undefined;

    const niceId = await getUniqueResourceName(orgId);
    const policyNiceId = await getUniqueResourcePolicyName(orgId);

    await db.transaction(async (trx) => {
        const adminRole = await trx
            .select()
            .from(roles)
            .where(and(eq(roles.isAdmin, true), eq(roles.orgId, orgId)))
            .limit(1);

        if (adminRole.length === 0) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, `Admin role not found`)
            );
        }

        const [defaultPolicy] = await trx
            .insert(resourcePolicies)
            .values({
                niceId: policyNiceId,
                orgId,
                name: `default policy for ${niceId}`,
                sso: true,
                scope: "resource"
            })
            .returning();

        // make this policy visible by the admin role
        await trx.insert(rolePolicies).values({
            roleId: adminRole[0].roleId,
            resourcePolicyId: defaultPolicy.resourcePolicyId
        });

        // make this policy visible by the current user
        if (req.user && !req.userOrgRoleIds?.includes(adminRole[0].roleId)) {
            await trx.insert(userPolicies).values({
                userId: req.user?.userId!,
                resourcePolicyId: defaultPolicy.resourcePolicyId
            });
        }

        const newResource = await trx
            .insert(resources)
            .values({
                niceId,
                orgId,
                name,
                mode: resolvedMode.mode,
                proxyPort,
                defaultResourcePolicyId: defaultPolicy.resourcePolicyId
            })
            .returning();

        await trx.insert(roleResources).values({
            roleId: adminRole[0].roleId,
            resourceId: newResource[0].resourceId
        });

        if (req.user && !req.userOrgRoleIds?.includes(adminRole[0].roleId)) {
            // make sure the user can access the resource
            await trx.insert(userResources).values({
                userId: req.user?.userId!,
                resourceId: newResource[0].resourceId
            });
        }

        resource = newResource[0];

        await usageService.add(orgId, LimitId.PUBLIC_RESOURCES, 1, trx);
    });

    if (!resource) {
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to create resource"
            )
        );
    }

    return response<CreateResourceResponse>(res, {
        data: resource,
        success: true,
        error: false,
        message: "Non-http resource created successfully",
        status: HttpCode.CREATED
    });
}

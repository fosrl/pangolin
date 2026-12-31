import {
    clientSiteResources,
    db,
    newts,
    orgs,
    roles,
    roleSiteResources,
    siteNetworks,
    networks,
    SiteResource,
    siteResources,
    sites,
    userSiteResources
} from "@server/db";
import { getUniqueSiteResourceName } from "@server/db/names";
import {
    getNextAvailableAliasAddress,
    isIpInCidr,
    overlapsTunnelIpv6Prefix,
    portRangeStringSchema
} from "@server/lib/ip";
import {
    rebuildClientAssociationsFromSiteResource,
    isOrgRebuildRateLimited
} from "@server/lib/rebuildClientAssociations";
import response from "@server/lib/response";
import logger from "@server/logger";
import { areAllInOrg } from "@server/lib/orgMembers";
import { OpenAPITags, registry } from "@server/openApi";
import {
    PrivateResourceIdParamsSchema,
    SiteResourceSchema
} from "@server/routers/siteResource/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import HttpCode from "@server/types/HttpCode";
import { and, eq, inArray, ne } from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { validateAndConstructDomain } from "@server/lib/domainUtils";
import { checkProvidedDomainAllowed } from "@server/lib/billing/providedDomains";
import { validateCidrAlias } from "@server/lib/cidrAlias";
import { createCertificate } from "@server/routers/certificates/createCertificate";
import {
    getExitNodeScopeForSiteResources,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";
import { build } from "@server/build";
import { usageService } from "@server/lib/billing/usageService";
import { LimitId } from "@server/lib/billing";
import {
    isInferenceFieldsError,
    resolveProviderAttachments,
    resourceAiProviderAttachmentSchema,
    setSiteResourceAiProviders,
    type ResourceAiProviderAttachment
} from "@server/lib/aiInferenceResource";

const createSiteResourceParamsSchema = z.strictObject({
    orgId: z.string()
});

const createSiteResourceSchema = z
    .strictObject({
        name: z.string().min(1).max(255),
        niceId: z
            .string()
            .min(1)
            .max(255)
            .regex(
                /^[a-zA-Z0-9-]+$/,
                "niceId can only contain letters, numbers, and dashes"
            )
            .optional(),
        // protocol: z.enum(["tcp", "udp"]).optional(),
        mode: z.enum(["host", "cidr", "http", "ssh", "inference", "gateway"]),
        ssl: z.boolean().optional(), // only used for http mode
        scheme: z.enum(["http", "https"]).optional(),
        siteIds: z.array(z.int()).optional(),
        siteId: z.number().int().positive().optional(), // DEPRECATED: for backward compatibility, we will convert this to siteIds array if provided
        destinationPort: z.int().positive().optional(),
        destination: z.string().min(1).nullish(),
        alias: z
            .string()
            .regex(
                /^(?:[a-zA-Z0-9*?](?:[a-zA-Z0-9*?-]{0,61}[a-zA-Z0-9*?])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
                "Alias must be a fully qualified domain name with optional wildcards (e.g., example.com, *.example.com, host-0?.example.internal)"
            )
            .optional()
            .openapi({
                description:
                    "Fully qualified domain name with optional wildcards, e.g., example.internal, *.example.internal, or host-0?.example.internal",
                example: "service.example.internal"
            }),
        cidrAlias: z.cidrv4().nullish().openapi({
            description:
                "For cidr mode only: an IPv4 range the same size as the destination that clients can use instead of it. Each address maps to the matching address in the destination, so ranges that overlap across sites can be told apart.",
            example: "192.168.100.0/24"
        }),
        userIds: z.array(z.string()),
        roleIds: z.array(z.int()),
        clientIds: z.array(z.int()),
        tcpPortRangeString: portRangeStringSchema,
        udpPortRangeString: portRangeStringSchema,
        disableIcmp: z.boolean().optional(),
        jit: z.boolean().optional().openapi({
            description:
                "Just-in-time: clients connect to this resource's sites on first use (a DNS lookup of its alias or an API request) instead of at connect, unless another resource already needs the site. Ignored for gateway and inference resources."
        }),
        authDaemonPort: z.int().positive().optional(),
        authDaemonMode: z.enum(["site", "remote", "native"]).optional(),
        pamMode: z.enum(["passthrough", "push"]).optional(),
        domainId: z.string().optional(), // only used for http mode, we need this to verify the alias is unique within the org
        subdomain: z.string().optional(), // only used for http mode, we need this to verify the alias is unique within the org
        aiProviders: z
            .array(resourceAiProviderAttachmentSchema)
            .optional()
            .describe(
                "For inference-mode site resources: AI providers to attach. Providers are attached in inherit mode, using each provider's own allow/block lists. Effective allow model keys must be unique across attached providers."
            ),
        allowAiTranslation: z
            .boolean()
            .optional()
            .describe(
                "For inference-mode resources: let the AI gateway serve client API formats an attached provider doesn't speak natively, by translating requests and responses."
            )
    })
    .strict()
    .refine(
        (data) => {
            if (
                (data.mode === "host" || data.mode === "ssh") &&
                data.destination
            ) {
                // Check if it's a valid IP address using zod (v4 or v6)
                const isValidIP = z
                    .union([z.ipv4(), z.ipv6()])
                    .safeParse(data.destination).success;

                if (isValidIP) {
                    return true;
                }

                // Check if it's a valid domain (hostname pattern, TLD not required)
                const domainRegex =
                    /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
                const isValidDomain = domainRegex.test(data.destination);
                const isValidAlias =
                    data.alias !== undefined &&
                    data.alias !== null &&
                    data.alias.trim() !== "";

                return isValidDomain && isValidAlias; // require the alias to be set in the case of domain
            } else if (data.mode === "http") {
                // we have to have a domainId defined
                if (!data.domainId) {
                    return false;
                }
            } else if (data.mode === "cidr") {
                // Check if it's a valid CIDR (v4 or v6)
                const isValidCIDR = z
                    .union([z.cidrv4(), z.cidrv6()])
                    .safeParse(data.destination).success;
                return isValidCIDR;
            }
            return true;
        },
        {
            message:
                "Destination must be a valid IP address or valid domain AND alias is required"
        }
    )
    .refine(
        (data) => {
            if (data.mode === "http") {
                return (
                    data.scheme !== undefined &&
                    data.scheme !== null &&
                    data.destinationPort !== undefined &&
                    data.destinationPort !== null &&
                    data.destinationPort >= 1 &&
                    data.destinationPort <= 65535
                );
            } else if (data.mode === "ssh") {
                // just check the destinationPort
                return (
                    data.destinationPort === undefined ||
                    (data.destinationPort !== null &&
                        data.destinationPort >= 1 &&
                        data.destinationPort <= 65535)
                );
            }
            return true;
        },
        {
            message:
                "HTTP mode requires scheme (http or https) and a valid destination port"
        }
    )
    .refine(
        (data) => {
            // destination is only optional for ssh mode with native authDaemonMode, inference, or gateway
            if (
                (data.mode === "ssh" && data.authDaemonMode === "native") ||
                data.mode == "inference" ||
                data.mode == "gateway"
            ) {
                return true;
            }
            return (
                data.destination !== undefined &&
                data.destination?.trim() !== ""
            );
        },
        {
            message:
                "Destination is required unless mode is ssh with authDaemonMode native, inference, or gateway"
        }
    )
    .refine((data) => !data.cidrAlias || data.mode === "cidr", {
        message: "CIDR alias can only be set for cidr mode"
    })
    .refine(
        (data) => {
            if (data.mode == "inference") {
                return true;
            }
            return (
                (data.siteIds !== undefined && data.siteIds.length > 0) ||
                data.siteId !== undefined
            );
        },
        {
            message: "At least one of siteIds or siteId must be provided"
        }
    )
    .refine(
        (data) => {
            if (data.mode !== "ssh") return true;
            const isSingleSiteMode =
                data.authDaemonMode === "native" ||
                (data.pamMode === "push" && data.authDaemonMode === "site") ||
                (data.pamMode === "push" && data.authDaemonMode === undefined);
            if (!isSingleSiteMode) return true;
            const effectiveSiteIds = [
                ...(data.siteIds ?? []),
                ...(data.siteId !== undefined ? [data.siteId] : [])
            ];
            const uniqueSiteIds = new Set(effectiveSiteIds);
            return uniqueSiteIds.size <= 1;
        },
        {
            message: "Only one site is allowed for this SSH daemon mode"
        }
    );

export type CreateSiteResourceBody = z.infer<typeof createSiteResourceSchema>;
export type CreateSiteResourceResponse = z.infer<typeof SiteResourceSchema>;

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/site-resource",
    description: "Create a new site resource.",
    tags: [OpenAPITags.PrivateResourceLegacy],
    request: {
        params: createSiteResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: createSiteResourceSchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(SiteResourceSchema, 201)
});

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/private-resource",
    description: "Create a new site resource.",
    tags: [OpenAPITags.PrivateResource],
    request: {
        params: createSiteResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: createSiteResourceSchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(SiteResourceSchema, 201)
});

export async function createSiteResource(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = createSiteResourceParamsSchema.safeParse(
            req.params
        );
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = createSiteResourceSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const {
            name,
            niceId,
            siteIds: siteIdsInput = [],
            siteId,
            mode,
            scheme,
            destinationPort,
            destination,
            ssl,
            alias,
            cidrAlias: cidrAliasInput,
            userIds,
            roleIds,
            clientIds,
            tcpPortRangeString,
            udpPortRangeString,
            disableIcmp,
            jit,
            authDaemonPort,
            authDaemonMode,
            pamMode,
            domainId,
            subdomain,
            aiProviders: aiProviderInputs,
            allowAiTranslation
        } = parsedBody.data;

        // Backward compatibility: merge deprecated siteId into siteIds array
        const siteIds = [...siteIdsInput];
        if (siteId !== undefined && !siteIds.includes(siteId)) {
            siteIds.push(siteId);
        }

        let providerAttachments: ResourceAiProviderAttachment[] = [];
        if (mode === "inference") {
            // A new site resource has no model selections yet, so providers
            // always start in inherit mode; select can be enabled afterwards.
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
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, resolved.error)
                );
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

        if (allowAiTranslation && mode !== "inference") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "AI translation can only be enabled on inference-mode resources"
                )
            );
        }

        if (build == "saas") {
            const usage = await usageService.getUsage(
                orgId,
                LimitId.PRIVATE_RESOURCES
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

                LimitId.PRIVATE_RESOURCES,
                {
                    ...usage,
                    instantaneousValue: (usage.instantaneousValue || 0) + 1
                } // We need to add one to know if we are violating the limit
            );
            if (rejectResource) {
                return next(
                    createHttpError(
                        HttpCode.FORBIDDEN,
                        "Private resource limit exceeded. Please upgrade your plan."
                    )
                );
            }
        }

        if (!(await areAllInOrg(orgId, { roleIds, userIds, clientIds }))) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Roles, users and clients must belong to this organization"
                )
            );
        }

        // Verify the site exists and belongs to the org
        const sitesToAssign = await db
            .select()
            .from(sites)
            .where(and(inArray(sites.siteId, siteIds), eq(sites.orgId, orgId)));

        if (sitesToAssign.length !== siteIds.length) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Some site not found")
            );
        }

        const [org] = await db
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, orgId))
            .limit(1);

        if (!org) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Organization not found")
            );
        }

        if (!org.subnet || !org.utilitySubnet) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Organization with ID ${orgId} has no subnet or utilitySubnet defined defined`
                )
            );
        }

        if (await isOrgRebuildRateLimited(org.orgId)) {
            return next(
                createHttpError(
                    HttpCode.TOO_MANY_REQUESTS,
                    "Too many concurrent rebuild operations for this organization. Please retry after a moment."
                )
            );
        }

        // gateway resources always route the whole subnet with everything open
        const effectiveDestination =
            mode === "gateway" ? "0.0.0.0/0" : destination;

        // Only check if destination is an IP address
        const isIp = z
            .union([z.ipv4(), z.ipv6()])
            .safeParse(effectiveDestination).success;
        if (
            isIp &&
            (isIpInCidr(effectiveDestination!, org.subnet) ||
                isIpInCidr(effectiveDestination!, org.utilitySubnet))
        ) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "IP can not be in the CIDR range of the organization's subnet or utility subnet"
                )
            );
        }

        if (overlapsTunnelIpv6Prefix(effectiveDestination, org.ipv6Prefix)) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Destination can not overlap the IPv6 range used for client and site tunnel addresses"
                )
            );
        }

        let cidrAlias: string | null = null;
        if (cidrAliasInput) {
            const result = await validateCidrAlias({
                orgId,
                cidrAlias: cidrAliasInput,
                destination: effectiveDestination
            });
            if (!result.ok) {
                return next(
                    createHttpError(
                        result.conflict
                            ? HttpCode.CONFLICT
                            : HttpCode.BAD_REQUEST,
                        result.error
                    )
                );
            }
            cidrAlias = result.cidrAlias;
        }

        if (domainId && alias) {
            // throw an error because we can only have one or the other
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Alias and domain cannot both be set. Please choose one or the other."
                )
            );
        }

        let fullDomain: string | null = null;
        let finalSubdomain: string | null = null;
        if (domainId) {
            const providedDomainError = await checkProvidedDomainAllowed(
                orgId,
                domainId,
                req.user
            );
            if (providedDomainError) return next(providedDomainError);

            // Validate domain and construct full domain
            const domainResult = await validateAndConstructDomain(
                domainId,
                orgId,
                subdomain
            );

            if (!domainResult.success) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, domainResult.error)
                );
            }

            fullDomain = domainResult.fullDomain;
            finalSubdomain = domainResult.subdomain;

            // make sure the full domain is unique
            const existingResource = await db
                .select()
                .from(siteResources)
                .where(
                    and(
                        eq(siteResources.fullDomain, fullDomain),
                        mode == "inference"
                            ? ne(siteResources.mode, "inference")
                            : eq(siteResources.mode, "inference")
                    )
                ); // exclude looking at the ones on exit nodes if this is an inference resource

            if (existingResource.length > 0) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        "Resource with that domain already exists"
                    )
                );
            }
        }

        // make sure the alias is unique within the org if provided
        if (alias) {
            const [conflict] = await db
                .select()
                .from(siteResources)
                .where(
                    and(
                        eq(siteResources.orgId, orgId),
                        eq(siteResources.alias, alias.trim())
                    )
                )
                .limit(1);

            if (conflict) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        "Alias already in use by another site resource"
                    )
                );
            }
        }

        let updatedNiceId = niceId;
        if (!niceId) {
            updatedNiceId = await getUniqueSiteResourceName(orgId);
        }

        let aliasAddress: string | null = null;
        let releaseAliasLock: (() => Promise<void>) | null = null;
        if (mode === "host" || mode === "http" || mode === "ssh") {
            // no alias address but we do have an alias for inference
            const { value, release } =
                await getNextAvailableAliasAddress(orgId);
            aliasAddress = value;
            releaseAliasLock = release;
        }

        let newSiteResource: SiteResource | undefined;
        try {
            await db.transaction(async (trx) => {
                let network: typeof networks.$inferSelect | undefined;
                if (mode !== "inference") {
                    [network] = await trx
                        .insert(networks)
                        .values({
                            scope: "resource",
                            orgId: orgId
                        })
                        .returning();

                    if (!network) {
                        return next(
                            createHttpError(
                                HttpCode.INTERNAL_SERVER_ERROR,
                                `Failed to create network`
                            )
                        );
                    }
                }

                let tcpPortRangeStringAdjusted = tcpPortRangeString;
                if (mode === "http" || mode === "inference") {
                    tcpPortRangeStringAdjusted = "443,80";
                } else if (mode === "ssh") {
                    tcpPortRangeStringAdjusted = destinationPort
                        ? destinationPort.toString()
                        : "22";
                } else if (mode === "gateway") {
                    tcpPortRangeStringAdjusted = "*";
                }

                let udpPortRangeStringAdjusted = udpPortRangeString;
                if (mode === "gateway") {
                    udpPortRangeStringAdjusted = "*";
                } else if (
                    mode === "http" ||
                    mode === "ssh" ||
                    mode === "inference"
                ) {
                    udpPortRangeStringAdjusted = "";
                }

                // default to true for http/ssh/inference, false otherwise;
                // gateway always allows icmp
                let disableIcmpAdjusted = disableIcmp ?? false;
                if (mode === "gateway") {
                    disableIcmpAdjusted = false;
                } else if (
                    mode === "http" ||
                    mode === "ssh" ||
                    mode === "inference"
                ) {
                    disableIcmpAdjusted = true;
                }

                // Create the site resource
                const insertValues: typeof siteResources.$inferInsert = {
                    niceId: updatedNiceId!,
                    orgId,
                    name,
                    mode,
                    ssl,
                    networkId: network ? network.networkId : null,
                    destination: effectiveDestination, // the ssh can be null
                    scheme,
                    destinationPort,
                    alias: alias ? alias.trim() : null,
                    aliasAddress,
                    cidrAlias,
                    tcpPortRangeString: tcpPortRangeStringAdjusted,
                    udpPortRangeString: udpPortRangeStringAdjusted,
                    disableIcmp: disableIcmpAdjusted,
                    // gateway and inference resources aren't connected
                    // through the site peers that JIT holds back
                    jit:
                        mode === "gateway" || mode === "inference"
                            ? false
                            : (jit ?? false),
                    domainId,
                    subdomain: finalSubdomain,
                    fullDomain,
                    requiresExitNodeConnection: mode === "inference", // in the future we might want to have different modes that do this
                    allowAiTranslation:
                        mode === "inference"
                            ? (allowAiTranslation ?? false)
                            : false
                };

                if (authDaemonPort !== undefined)
                    insertValues.authDaemonPort = authDaemonPort;
                if (authDaemonMode !== undefined)
                    insertValues.authDaemonMode = authDaemonMode;
                if (pamMode !== undefined) insertValues.pamMode = pamMode;

                [newSiteResource] = await trx
                    .insert(siteResources)
                    .values(insertValues)
                    .returning();

                const siteResourceId = newSiteResource.siteResourceId;

                if (providerAttachments.length > 0) {
                    await setSiteResourceAiProviders(
                        siteResourceId,
                        providerAttachments,
                        trx
                    );
                }

                //////////////////// update the associations ////////////////////

                if (network) {
                    for (const siteId of siteIds) {
                        await trx.insert(siteNetworks).values({
                            siteId: siteId,
                            networkId: network.networkId
                        });
                    }
                }

                const [adminRole] = await trx
                    .select()
                    .from(roles)
                    .where(and(eq(roles.isAdmin, true), eq(roles.orgId, orgId)))
                    .limit(1);

                if (!adminRole) {
                    return next(
                        createHttpError(
                            HttpCode.NOT_FOUND,
                            `Admin role not found`
                        )
                    );
                }

                await trx.insert(roleSiteResources).values({
                    roleId: adminRole.roleId,
                    siteResourceId: siteResourceId
                });

                if (roleIds.length > 0) {
                    await trx.insert(roleSiteResources).values(
                        roleIds.map((roleId) => ({
                            roleId,
                            siteResourceId
                        }))
                    );
                }

                if (userIds.length > 0) {
                    await trx.insert(userSiteResources).values(
                        userIds.map((userId) => ({
                            userId,
                            siteResourceId
                        }))
                    );
                }

                if (clientIds.length > 0) {
                    await trx.insert(clientSiteResources).values(
                        clientIds.map((clientId) => ({
                            clientId,
                            siteResourceId
                        }))
                    );
                }

                for (const siteToAssign of sitesToAssign) {
                    const [newt] = await trx
                        .select()
                        .from(newts)
                        .where(eq(newts.siteId, siteToAssign.siteId))
                        .limit(1);

                    if (!newt) {
                        return next(
                            createHttpError(
                                HttpCode.NOT_FOUND,
                                `Newt not found for site ${siteToAssign.siteId}`
                            )
                        );
                    }
                }

                await usageService.add(
                    orgId,
                    LimitId.PRIVATE_RESOURCES,
                    1,
                    trx
                );
            });
        } finally {
            await releaseAliasLock?.();
        }

        if (!newSiteResource) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "Site resource creation failed"
                )
            );
        }

        logger.info(
            `Created site resource ${newSiteResource.siteResourceId} for org ${orgId}`
        );

        if (
            ssl &&
            (mode === "http" || mode == "inference") &&
            domainId &&
            fullDomain
        ) {
            await createCertificate(domainId, fullDomain, db);
        }

        // Run in the background after the response is sent. Wrapped in its
        // own transaction so it always executes on the primary — avoiding any
        // replica-lag issues while still allowing the HTTP response to return
        // early.
        rebuildClientAssociationsFromSiteResource(newSiteResource!).catch(
            (err) => {
                logger.error(
                    `Error rebuilding client associations for site resource ${newSiteResource!.siteResourceId}:`,
                    err
                );
            }
        );

        notifyTraefikConfigChanged(
            getExitNodeScopeForSiteResources([newSiteResource.siteResourceId]),
            `site resource ${newSiteResource.siteResourceId} created`
        );

        return response<CreateSiteResourceResponse>(res, {
            data: newSiteResource,
            success: true,
            error: false,
            message: "Site resource created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error("Error creating site resource:", error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to create site resource"
            )
        );
    }
}

import {
    clientSiteResources,
    db,
    orgs,
    roles,
    roleSiteResources,
    siteNetworks,
    SiteResource,
    siteResources,
    sites,
    userSiteResources
} from "@server/db";
import { validateAndConstructDomain } from "@server/lib/domainUtils";
import { domainToCheckOnUpdate } from "@server/lib/billing/providedDomainRules";
import { checkProvidedDomainAllowed } from "@server/lib/billing/providedDomains";
import response from "@server/lib/response";
import { eq, and, ne, inArray } from "drizzle-orm";
import { OpenAPITags, registry } from "@server/openApi";
import {
    PrivateResourceIdParamsSchema,
    SiteResourceSchema
} from "@server/routers/siteResource/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import {
    isIpInCidr,
    overlapsTunnelIpv6Prefix,
    portRangeStringSchema
} from "@server/lib/ip";
import {
    handleMessagingForUpdatedSiteResource,
    isOrgRebuildRateLimited,
    rebuildClientAssociationsFromSiteResource,
    waitForSiteResourceRebuildIdle
} from "@server/lib/rebuildClientAssociations";
import logger from "@server/logger";
import { areAllInOrg } from "@server/lib/orgMembers";
import HttpCode from "@server/types/HttpCode";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { clearSiteResourceAiConfig } from "@server/lib/aiInferenceResource";
import { build } from "@server/build";
import { createCertificate } from "../certificates/createCertificate";
import { validateCidrAlias } from "@server/lib/cidrAlias";
import {
    getExitNodeScopeForSiteResources,
    mergeExitNodeScopes,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";

const updateSiteResourceParamsSchema = z.strictObject({
    siteResourceId: z.coerce.number().int().positive()
});

const updateSiteResourceSchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        siteIds: z.array(z.int()).optional(),
        siteId: z.int().positive().optional(),
        // niceId: z.string().min(1).max(255).regex(/^[a-zA-Z0-9-]+$/, "niceId can only contain letters, numbers, and dashes").optional(),
        niceId: z
            .string()
            .min(1)
            .max(255)
            .regex(
                /^[a-zA-Z0-9-]+$/,
                "niceId can only contain letters, numbers, and dashes"
            )
            .optional(),
        // mode: z.enum(["host", "cidr", "port"]).optional(),
        mode: z
            .enum(["host", "cidr", "http", "ssh", "inference", "gateway"])
            .optional(),
        ssl: z.boolean().optional(),
        scheme: z.enum(["http", "https"]).nullish(),
        destinationPort: z.int().positive().nullish(),
        destination: z.string().min(1).nullish(),
        enabled: z.boolean().optional(),
        alias: z
            .string()
            .regex(
                /^(?:[a-zA-Z0-9*?](?:[a-zA-Z0-9*?-]{0,61}[a-zA-Z0-9*?])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
                "Alias must be a fully qualified domain name with optional wildcards (e.g., example.internal, *.example.internal, host-0?.example.internal)"
            )
            .nullish()
            .openapi({
                description:
                    "Fully qualified domain name with optional wildcards, e.g., example.internal, *.example.internal, or host-0?.example.internal",
                example: "service.example.internal"
            }),
        cidrAlias: z.cidrv4().nullish().openapi({
            description:
                "For cidr mode only: an IPv4 range the same size as the destination that clients can use instead of it. Each address maps to the matching address in the destination, so ranges that overlap across sites can be told apart. Set to null to remove it.",
            example: "192.168.100.0/24"
        }),
        userIds: z.array(z.string()).optional(),
        roleIds: z.array(z.int()).optional(),
        clientIds: z.array(z.int()).optional(),
        tcpPortRangeString: portRangeStringSchema,
        udpPortRangeString: portRangeStringSchema,
        disableIcmp: z.boolean().optional(),
        jit: z.boolean().optional().openapi({
            description:
                "Just-in-time: clients connect to this resource's sites on first use (a DNS lookup of its alias or an API request) instead of at connect, unless another resource already needs the site. Ignored for gateway and inference resources."
        }),
        authDaemonPort: z.int().positive().nullish(),
        authDaemonMode: z.enum(["site", "remote", "native"]).optional(),
        pamMode: z.enum(["passthrough", "push"]).optional(),
        domainId: z.string().optional(),
        subdomain: z.string().optional(),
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
                (data.mode === "host" || data.mode == "ssh") &&
                data.destination
            ) {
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
            } else if (data.mode === "cidr" && data.destination) {
                // Check if it's a valid CIDR (v4 or v6)
                const isValidCIDR = z
                    .union([z.cidrv4(), z.cidrv6()])
                    .safeParse(data.destination).success;
                return isValidCIDR;
            } else if (data.mode === "http") {
                // we have to have a domainId defined
                if (!data.domainId) {
                    return false;
                }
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
                // destinationPort is optional for native mode; allow null/undefined
                return (
                    data.destinationPort == null ||
                    (data.destinationPort >= 1 && data.destinationPort <= 65535)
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
            // this is a partial update; only enforce destination when the
            // caller is actually changing mode or destination
            if (data.mode === undefined && data.destination === undefined) {
                return true;
            }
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
    .refine(
        (data) =>
            !data.cidrAlias || data.mode === undefined || data.mode === "cidr",
        {
            message: "CIDR alias can only be set for cidr mode"
        }
    )
    .refine(
        (data) => {
            if (data.mode == "inference") {
                return true;
            }
            // if neither is provided, the existing site associations are left unchanged
            if (data.siteIds === undefined && data.siteId === undefined) {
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

export type UpdateSiteResourceBody = z.infer<typeof updateSiteResourceSchema>;
export type UpdateSiteResourceResponse = z.infer<typeof SiteResourceSchema>;

registry.registerPath({
    method: "post",
    path: "/site-resource/{siteResourceId}",
    description: "Update a site resource.",
    tags: [OpenAPITags.PrivateResourceLegacy],
    request: {
        params: updateSiteResourceParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateSiteResourceSchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(SiteResourceSchema)
});

registry.registerPath({
    method: "post",
    path: "/private-resource/{resourceId}",
    description: "Update a site resource.",
    tags: [OpenAPITags.PrivateResource],
    request: {
        params: PrivateResourceIdParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateSiteResourceSchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(SiteResourceSchema)
});

export async function updateSiteResource(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = updateSiteResourceParamsSchema.safeParse(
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

        const parsedBody = updateSiteResourceSchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { siteResourceId } = parsedParams.data;
        const {
            name,
            siteIds: siteIdsInput,
            siteId,
            niceId,
            mode,
            scheme,
            destination,
            destinationPort,
            alias,
            cidrAlias,
            ssl,
            enabled,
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
            allowAiTranslation
        } = parsedBody.data;

        // Backward compatibility: merge deprecated siteId into siteIds array
        const siteIdsProvided =
            siteIdsInput !== undefined || siteId !== undefined;
        let siteIds: number[] | undefined;
        if (siteIdsProvided) {
            siteIds = [...(siteIdsInput ?? [])];
            if (siteId !== undefined && !siteIds.includes(siteId)) {
                siteIds.push(siteId);
            }
        }

        // Check if site resource exists
        const [existingSiteResource] = await db
            .select()
            .from(siteResources)
            .where(and(eq(siteResources.siteResourceId, siteResourceId)))
            .limit(1);

        if (!existingSiteResource) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Site resource not found")
            );
        }

        const [org] = await db
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, existingSiteResource.orgId))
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
                    `Organization with ID ${existingSiteResource.orgId} has no subnet or utilitySubnet defined defined`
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

        if (!(await areAllInOrg(org.orgId, { roleIds, userIds, clientIds }))) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "Roles, users and clients must belong to this organization"
                )
            );
        }

        // Verify the site exists and belongs to the org
        if (siteIds !== undefined) {
            const sitesToAssign = await db
                .select()
                .from(sites)
                .where(
                    and(
                        inArray(sites.siteId, siteIds),
                        eq(sites.orgId, existingSiteResource.orgId)
                    )
                );

            if (sitesToAssign.length !== siteIds.length) {
                return next(
                    createHttpError(HttpCode.NOT_FOUND, "Some site not found")
                );
            }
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

        // undefined means "leave unchanged" (partial update)
        let finalCidrAlias: string | null | undefined = undefined;
        const effectiveMode = mode ?? existingSiteResource.mode;
        if (allowAiTranslation && effectiveMode !== "inference") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "AI translation can only be enabled on inference-mode resources"
                )
            );
        }
        if (effectiveMode !== "cidr") {
            if (cidrAlias) {
                return next(
                    createHttpError(
                        HttpCode.BAD_REQUEST,
                        "CIDR alias can only be set for cidr mode"
                    )
                );
            }
            // the alias has no meaning outside of cidr mode
            if (existingSiteResource.cidrAlias) {
                finalCidrAlias = null;
            }
        } else {
            const candidateCidrAlias =
                cidrAlias !== undefined
                    ? cidrAlias
                    : existingSiteResource.cidrAlias;
            if (!candidateCidrAlias) {
                if (cidrAlias !== undefined) {
                    finalCidrAlias = null;
                }
            } else if (cidrAlias !== undefined || destination !== undefined) {
                // check a new alias, or the existing one against a new destination
                const result = await validateCidrAlias({
                    orgId: existingSiteResource.orgId,
                    cidrAlias: candidateCidrAlias,
                    destination:
                        destination !== undefined
                            ? destination
                            : existingSiteResource.destination,
                    siteResourceId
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
                finalCidrAlias = result.cidrAlias;
            }
        }

        const existingSiteNetworks = existingSiteResource.networkId
            ? await db
                  .select()
                  .from(siteNetworks)
                  .where(
                      eq(siteNetworks.networkId, existingSiteResource.networkId)
                  )
            : [];
        const existingSiteIds = existingSiteNetworks.map((sn) => sn.siteId);

        // the domain, mode or network may change, so the nodes that served
        // it before need to reload as well as the ones that serve it after
        const exitNodeScopeBefore = await getExitNodeScopeForSiteResources([
            siteResourceId
        ]);

        // fullDomain says whether a domain is in use: a resource that left
        // http mode still has its old domainId. Leaving http mode in this
        // request without sending a domainId drops the domain too (see below)
        const usesDomain =
            !!existingSiteResource.fullDomain &&
            (!!domainId || mode === undefined || mode === "http");
        const domainToCheck = domainToCheckOnUpdate(
            { domainId, subdomain, enabled },
            {
                ...existingSiteResource,
                domainId: usesDomain ? existingSiteResource.domainId : null
            }
        );
        if (domainToCheck) {
            const providedDomainError = await checkProvidedDomainAllowed(
                org.orgId,
                domainToCheck,
                req.user
            );
            if (providedDomainError) return next(providedDomainError);
        }

        // undefined means "leave unchanged" (partial update); only nulled out
        // when the mode is explicitly being changed away from http
        let fullDomain: string | null | undefined = undefined;
        let finalSubdomain: string | null | undefined = undefined;
        if (domainId) {
            // Validate domain and construct full domain
            const domainResult = await validateAndConstructDomain(
                domainId,
                org.orgId,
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
            const [existingDomain] = await db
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

            if (
                existingDomain &&
                existingDomain.siteResourceId !==
                    existingSiteResource.siteResourceId
            ) {
                return next(
                    createHttpError(
                        HttpCode.CONFLICT,
                        "Resource with that domain already exists"
                    )
                );
            }
        } else if (mode !== undefined && mode !== "http") {
            // mode is explicitly changing away from http, so the resource
            // can no longer have a domain associated with it
            fullDomain = null;
            finalSubdomain = null;
        }

        // make sure the alias is unique within the org if provided
        if (alias) {
            const [conflict] = await db
                .select()
                .from(siteResources)
                .where(
                    and(
                        eq(siteResources.orgId, existingSiteResource.orgId),
                        eq(siteResources.alias, alias.trim()),
                        ne(siteResources.siteResourceId, siteResourceId) // exclude self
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

        let updatedSiteResource: SiteResource | undefined;
        // defaults to the existing sites; only overwritten below if siteIds/siteId was provided
        let updatedSiteIds: number[] = [...existingSiteIds];
        await db.transaction(async (trx) => {
            // Update the site resource
            const sshPamSet =
                authDaemonPort !== undefined ||
                authDaemonMode !== undefined ||
                pamMode !== undefined
                    ? {
                          ...(authDaemonPort !== undefined && {
                              authDaemonPort
                          }),
                          ...(authDaemonMode !== undefined && {
                              authDaemonMode
                          }),
                          ...(pamMode !== undefined && {
                              pamMode
                          })
                      }
                    : {};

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

            // undefined means "leave unchanged" (partial update); only
            // adjusted when the mode is explicitly being changed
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

            let disableIcmpAdjusted = disableIcmp;
            if (mode === "gateway") {
                disableIcmpAdjusted = false;
            } else if (
                mode === "http" ||
                mode === "ssh" ||
                mode === "inference"
            ) {
                disableIcmpAdjusted = true;
            } else if (mode !== undefined) {
                disableIcmpAdjusted = disableIcmp ?? false;
            }

            // gateway and inference resources aren't connected through the
            // site peers that JIT holds back
            const modeAfterUpdate = mode ?? existingSiteResource.mode;
            const jitAdjusted =
                modeAfterUpdate === "gateway" || modeAfterUpdate === "inference"
                    ? false
                    : jit;

            // translation only applies to inference resources, so it is
            // cleared when a resource leaves inference mode
            const allowAiTranslationAdjusted =
                modeAfterUpdate === "inference"
                    ? allowAiTranslation
                    : existingSiteResource.allowAiTranslation
                      ? false
                      : undefined;

            [updatedSiteResource] = await trx
                .update(siteResources)
                .set({
                    name: name,
                    niceId: niceId,
                    mode: mode,
                    scheme,
                    ssl,
                    destination:
                        mode === "gateway" ? effectiveDestination : destination,
                    destinationPort: destinationPort,
                    enabled: enabled,
                    alias:
                        alias !== undefined
                            ? alias
                                ? alias.trim()
                                : null
                            : undefined,
                    cidrAlias: finalCidrAlias,
                    tcpPortRangeString: tcpPortRangeStringAdjusted,
                    udpPortRangeString: udpPortRangeStringAdjusted,
                    disableIcmp: disableIcmpAdjusted,
                    jit: jitAdjusted,
                    allowAiTranslation: allowAiTranslationAdjusted,
                    domainId,
                    subdomain: finalSubdomain,
                    fullDomain,
                    networkId: mode === "inference" ? null : undefined,
                    requiresExitNodeConnection:
                        mode !== undefined ? mode === "inference" : undefined,
                    ...sshPamSet
                })
                .where(and(eq(siteResources.siteResourceId, siteResourceId)))
                .returning();

            const effectiveMode = mode ?? existingSiteResource.mode;
            if (
                existingSiteResource.mode === "inference" &&
                effectiveMode !== "inference"
            ) {
                await clearSiteResourceAiConfig(siteResourceId, trx);
            }

            //////////////////// update the associations ////////////////////

            if (mode === "inference") {
                // inference resources are not attached to any site network
                if (existingSiteResource.networkId) {
                    await trx
                        .delete(siteNetworks)
                        .where(
                            eq(
                                siteNetworks.networkId,
                                existingSiteResource.networkId
                            )
                        );
                }
                updatedSiteIds = [];
            } else if (siteIds !== undefined) {
                // delete the site - site resources associations
                await trx
                    .delete(siteNetworks)
                    .where(
                        eq(
                            siteNetworks.networkId,
                            updatedSiteResource.networkId!
                        )
                    );

                updatedSiteIds = [];
                for (const siteId of siteIds) {
                    await trx.insert(siteNetworks).values({
                        siteId: siteId,
                        networkId: updatedSiteResource.networkId!
                    });
                    updatedSiteIds.push(siteId);
                }
            }

            if (clientIds !== undefined) {
                await trx
                    .delete(clientSiteResources)
                    .where(
                        eq(clientSiteResources.siteResourceId, siteResourceId)
                    );

                if (clientIds.length > 0) {
                    await trx.insert(clientSiteResources).values(
                        clientIds.map((clientId) => ({
                            clientId,
                            siteResourceId
                        }))
                    );
                }
            }

            if (userIds !== undefined) {
                await trx
                    .delete(userSiteResources)
                    .where(
                        eq(userSiteResources.siteResourceId, siteResourceId)
                    );

                if (userIds.length > 0) {
                    await trx.insert(userSiteResources).values(
                        userIds.map((userId) => ({
                            userId,
                            siteResourceId
                        }))
                    );
                }
            }

            if (roleIds !== undefined) {
                // Get all admin role IDs for this org to exclude from deletion
                const adminRoles = await trx
                    .select()
                    .from(roles)
                    .where(
                        and(
                            eq(roles.isAdmin, true),
                            eq(roles.orgId, updatedSiteResource.orgId)
                        )
                    );
                const adminRoleIds = adminRoles.map((role) => role.roleId);

                if (adminRoleIds.length > 0) {
                    await trx.delete(roleSiteResources).where(
                        and(
                            eq(
                                roleSiteResources.siteResourceId,
                                siteResourceId
                            ),
                            ne(roleSiteResources.roleId, adminRoleIds[0]) // delete all but the admin role
                        )
                    );
                } else {
                    await trx
                        .delete(roleSiteResources)
                        .where(
                            eq(roleSiteResources.siteResourceId, siteResourceId)
                        );
                }

                if (roleIds.length > 0) {
                    await trx.insert(roleSiteResources).values(
                        roleIds.map((roleId) => ({
                            roleId,
                            siteResourceId
                        }))
                    );
                }
            }

            logger.info(`Updated site resource ${siteResourceId}`);
        });

        if (!updatedSiteResource) {
            throw new Error("No updated resource found after update");
        }

        const finalUpdatedSiteResource = updatedSiteResource;

        if (
            ssl &&
            (mode === "http" || mode == "inference") &&
            domainId &&
            fullDomain
        ) {
            await createCertificate(domainId, fullDomain, db);
        }

        rebuildClientAssociationsFromSiteResource(finalUpdatedSiteResource)
            .then(() =>
                waitForSiteResourceRebuildIdle(
                    finalUpdatedSiteResource.siteResourceId
                )
            )
            .then(() =>
                handleMessagingForUpdatedSiteResource(
                    existingSiteResource,
                    finalUpdatedSiteResource,
                    existingSiteIds,
                    updatedSiteIds
                )
            )
            .catch((e) => {
                logger.error(
                    `Failed to rebuild and handle messaging for site resource ${siteResourceId}. Error: ${e}`
                );
            });

        notifyTraefikConfigChanged(
            getExitNodeScopeForSiteResources([siteResourceId]).then((after) =>
                mergeExitNodeScopes(exitNodeScopeBefore, after)
            ),
            `site resource ${siteResourceId} updated`
        );

        return response<UpdateSiteResourceResponse>(res, {
            data: updatedSiteResource,
            success: true,
            error: false,
            message: "Site resource updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error("Error updating site resource:", error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Failed to update site resource"
            )
        );
    }
}

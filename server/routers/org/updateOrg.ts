import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { db } from "@server/db";
import { orgs, users } from "@server/db";
import { eq } from "drizzle-orm";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { OrgSchema } from "@server/routers/org/types";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { build } from "@server/build";
import { cache } from "#dynamic/lib/cache";
import {
    enforcePaidFields,
    hasUpdates,
    paidField
} from "@server/lib/billing/paidFields";
import { TierFeature } from "@server/lib/billing/tierMatrix";
import { getOrgTierData } from "#dynamic/lib/billing";
import { pushPoliciesForOrg } from "@server/lib/dnsBlocklist";

const updateOrgParamsSchema = z.strictObject({
    orgId: z.string()
});

const retentionDays = () =>
    z
        .number()
        .min(build === "saas" ? 0 : -1)
        .optional();

// a log feature is off when its logs aren't kept
const logRetention = (feature: TierFeature, label: string) =>
    paidField(retentionDays(), { feature, label, off: [0, null] });

const updateOrgBodySchema = z
    .strictObject({
        name: z.string().min(1).max(255).optional(),
        requireTwoFactor: paidField(z.boolean().optional(), {
            feature: TierFeature.TwoFactorEnforcement,
            label: "Two-factor enforcement",
            off: [false, null]
        }),
        maxSessionLengthHours: paidField(z.number().nullable().optional(), {
            feature: TierFeature.SessionDurationPolicies,
            label: "Session duration policies",
            off: [null]
        }),
        passwordExpiryDays: paidField(z.number().nullable().optional(), {
            feature: TierFeature.PasswordExpirationPolicies,
            label: "Password expiration policies",
            off: [null]
        }),
        settingsLogRetentionDaysRequest: retentionDays(),
        settingsLogRetentionDaysAccess: logRetention(
            TierFeature.AccessLogs,
            "Access logs"
        ),
        settingsLogRetentionDaysAction: logRetention(
            TierFeature.ActionLogs,
            "Action logs"
        ),
        settingsLogRetentionDaysConnection: logRetention(
            TierFeature.ConnectionLogs,
            "Connection logs"
        ),
        settingsLogRetentionDaysAISessions: logRetention(
            TierFeature.AISessionLogs,
            "AI session logs"
        ),
        settingsLogRetentionDaysSsh: logRetention(
            TierFeature.SSHSessionLogs,
            "SSH session logs"
        ),
        settingsLogRetentionDaysDns: logRetention(
            TierFeature.DnsBlocking,
            "DNS blocking logs"
        ),
        settingsLogRetentionDaysAiGovernance: logRetention(
            TierFeature.AiGovernance,
            "AI governance logs"
        ),
        approvalEmailsEnabled: z.boolean().optional(),
        settingsEnableGlobalNewtAutoUpdate: paidField(z.boolean().optional(), {
            feature: TierFeature.NewtAutoUpdate,
            label: "Site auto-update",
            off: [false, null],
            // keep it off after a downgrade
            whenUnlicensed: false
        })
    })
    .refine((data) => Object.keys(data).length > 0, {
        error: "At least one field must be provided for update"
    });

export type UpdateOrgResponse = z.infer<typeof OrgSchema>;

registry.registerPath({
    method: "post",
    path: "/org/{orgId}",
    description: "Update an organization",
    tags: [OpenAPITags.Org],
    request: {
        params: updateOrgParamsSchema,
        body: {
            content: {
                "application/json": {
                    schema: updateOrgBodySchema
                }
            }
        }
    },
    responses: createApiSuccessResponses(OrgSchema)
});

export async function updateOrg(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = updateOrgParamsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = updateOrgBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;

        const [currentOrg] = await db
            .select()
            .from(orgs)
            .where(eq(orgs.orgId, orgId))
            .limit(1);
        if (!currentOrg) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Organization with ID ${orgId} not found`
                )
            );
        }

        // refuses paid settings the org isn't licensed for (403 naming the
        // feature), drops the ones sent unchanged, and keeps site auto-update
        // off when unlicensed
        const paidError = await enforcePaidFields(
            orgId,
            parsedBody.data as Record<string, unknown>,
            updateOrgBodySchema,
            currentOrg
        );
        if (paidError) return next(paidError);

        if (build == "saas") {
            const { tier } = await getOrgTierData(orgId);

            // Determine max allowed retention days based on tier
            let maxRetentionDays: number | null = null;
            if (!tier) {
                maxRetentionDays = 3;
            } else if (tier === "tier1") {
                maxRetentionDays = 7;
            } else if (tier === "tier2") {
                maxRetentionDays = 30;
            } else if (tier === "tier3") {
                maxRetentionDays = 90;
            }
            // For enterprise tier, no check (maxRetentionDays remains null)

            if (maxRetentionDays !== null) {
                if (
                    parsedBody.data.settingsLogRetentionDaysRequest !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysRequest >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysAccess !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysAccess >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysAction !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysAction >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysConnection !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysConnection >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysAISessions !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysAISessions >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysSsh !== undefined &&
                    parsedBody.data.settingsLogRetentionDaysSsh >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysDns !== undefined &&
                    parsedBody.data.settingsLogRetentionDaysDns >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
                if (
                    parsedBody.data.settingsLogRetentionDaysAiGovernance !==
                        undefined &&
                    parsedBody.data.settingsLogRetentionDaysAiGovernance >
                        maxRetentionDays
                ) {
                    return next(
                        createHttpError(
                            HttpCode.FORBIDDEN,
                            `You are not allowed to set log retention days greater than ${maxRetentionDays} with your current subscription`
                        )
                    );
                }
            }
        }

        // Devices report DNS queries only while the org keeps them, so turning
        // the DNS log on or off has to reach connected devices.
        // The same goes for AI governance events.
        let dnsLogWasOn: boolean | null = null;
        let aiLogWasOn: boolean | null = null;
        if (
            parsedBody.data.settingsLogRetentionDaysDns !== undefined ||
            parsedBody.data.settingsLogRetentionDaysAiGovernance !== undefined
        ) {
            const [current] = await db
                .select({
                    dnsDays: orgs.settingsLogRetentionDaysDns,
                    aiDays: orgs.settingsLogRetentionDaysAiGovernance
                })
                .from(orgs)
                .where(eq(orgs.orgId, orgId))
                .limit(1);
            if (current) {
                dnsLogWasOn = current.dnsDays !== 0;
                aiLogWasOn = current.aiDays !== 0;
            }
        }

        const updates = {
            name: parsedBody.data.name,
            requireTwoFactor: parsedBody.data.requireTwoFactor,
            maxSessionLengthHours: parsedBody.data.maxSessionLengthHours,
            passwordExpiryDays: parsedBody.data.passwordExpiryDays,
            settingsLogRetentionDaysRequest:
                parsedBody.data.settingsLogRetentionDaysRequest,
            settingsLogRetentionDaysAccess:
                parsedBody.data.settingsLogRetentionDaysAccess,
            settingsLogRetentionDaysAction:
                parsedBody.data.settingsLogRetentionDaysAction,
            settingsLogRetentionDaysConnection:
                parsedBody.data.settingsLogRetentionDaysConnection,
            settingsLogRetentionDaysAISessions:
                parsedBody.data.settingsLogRetentionDaysAISessions,
            settingsLogRetentionDaysSsh:
                parsedBody.data.settingsLogRetentionDaysSsh,
            settingsLogRetentionDaysDns:
                parsedBody.data.settingsLogRetentionDaysDns,
            settingsLogRetentionDaysAiGovernance:
                parsedBody.data.settingsLogRetentionDaysAiGovernance,
            approvalEmailsEnabled: parsedBody.data.approvalEmailsEnabled,
            settingsEnableGlobalNewtAutoUpdate:
                parsedBody.data.settingsEnableGlobalNewtAutoUpdate
        };
        // nothing left to change: a no-op, not an empty UPDATE
        const updatedOrg = hasUpdates(updates)
            ? await db
                  .update(orgs)
                  .set(updates)
                  .where(eq(orgs.orgId, orgId))
                  .returning()
            : [currentOrg];

        if (updatedOrg.length === 0) {
            return next(
                createHttpError(
                    HttpCode.NOT_FOUND,
                    `Organization with ID ${orgId} not found`
                )
            );
        }

        // invalidate the cache for all of the orgs retention days
        await cache.del(`org_${orgId}_retentionDays`);
        await cache.del(`org_${orgId}_actionDays`);
        await cache.del(`org_${orgId}_accessDays`);
        await cache.del(`org_${orgId}_connectionDays`);
        await cache.del(`org_${orgId}_aiSessionsDays`);
        await cache.del(`org_${orgId}_dnsDays`);
        await cache.del(`org_${orgId}_aiGovernanceDays`);

        if (
            (dnsLogWasOn !== null &&
                dnsLogWasOn !==
                    (updatedOrg[0].settingsLogRetentionDaysDns !== 0)) ||
            (aiLogWasOn !== null &&
                aiLogWasOn !==
                    (updatedOrg[0].settingsLogRetentionDaysAiGovernance !== 0))
        ) {
            await pushPoliciesForOrg(orgId);
        }

        // sshCaPrivateKey is encrypted, but it should never leave the server
        const { sshCaPrivateKey: _, ...orgWithoutPrivateKey } = updatedOrg[0];

        return response<UpdateOrgResponse>(res, {
            data: orgWithoutPrivateKey,
            success: true,
            error: false,
            message: "Organization updated successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}

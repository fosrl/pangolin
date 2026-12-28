import {
    aiProviders,
    aiUsageRecords,
    alertRules,
    apiKeys,
    blueprints,
    clients,
    db,
    idp,
    orgs,
    resources,
    roles,
    sessions,
    siteResources,
    sites,
    users
} from "@server/db";
import {
    and,
    count,
    countDistinct,
    eq,
    gt,
    gte,
    isNotNull,
    isNull,
    ne,
    notInArray
} from "drizzle-orm";
import { UserType } from "@server/types/UserTypes";
import { build } from "@server/build";
import config from "@server/lib/config";
import license from "#dynamic/license/license";
import { APP_VERSION } from "./consts";

export const TELEMETRY_VERSION = 2;

export const USAGE_REPORT_EVENT = "usage_report";

export type ReportReason = "startup" | "scheduled";

export type UsageCounts = Awaited<ReturnType<typeof collectUsageCounts>>;

const DAY_MS = 24 * 60 * 60 * 1000;

async function countOf(query: Promise<{ count: number }[]>): Promise<number> {
    const [row] = await query;
    return Number(row?.count ?? 0);
}

/**
 * Counts of what the server has set up, plus activity in the last 7 days.
 * Activity windows are fixed (not "since the last report") so a report means
 * the same thing whether it was sent at startup or on schedule.
 */
export async function collectUsageCounts(now = Date.now()) {
    const sevenDaysAgoMs = now - 7 * DAY_MS;
    const sevenDaysAgoSec = Math.floor(sevenDaysAgoMs / 1000);

    const siteTypeCount = (type: string) =>
        countOf(
            db
                .select({ count: count() })
                .from(sites)
                .where(eq(sites.type, type))
        );
    const siteResourceModeCount = (mode: string) =>
        countOf(
            db
                .select({ count: count() })
                .from(siteResources)
                .where(eq(siteResources.mode, mode as never))
        );

    return {
        // Sites
        num_sites: await countOf(db.select({ count: count() }).from(sites)),
        num_sites_online: await countOf(
            db
                .select({ count: count() })
                .from(sites)
                .where(eq(sites.online, true))
        ),
        num_newt_sites: await siteTypeCount("newt"),
        num_local_sites: await siteTypeCount("local"),
        num_wg_sites: await siteTypeCount("wireguard"),

        // Users and organizations
        num_users: await countOf(db.select({ count: count() }).from(users)),
        num_users_internal: await countOf(
            db
                .select({ count: count() })
                .from(users)
                .where(eq(users.type, UserType.Internal))
        ),
        num_users_oidc: await countOf(
            db
                .select({ count: count() })
                .from(users)
                .where(eq(users.type, UserType.OIDC))
        ),
        num_organizations: await countOf(
            db.select({ count: count() }).from(orgs)
        ),
        num_identity_providers: await countOf(
            db.select({ count: count() }).from(idp)
        ),
        num_api_keys: await countOf(
            db.select({ count: count() }).from(apiKeys)
        ),
        num_custom_roles: await countOf(
            db
                .select({ count: count() })
                .from(roles)
                .where(
                    and(
                        eq(roles.isAdmin, false),
                        notInArray(roles.name, ["Member"])
                    )
                )
        ),
        num_alert_rules: await countOf(
            db.select({ count: count() }).from(alertRules)
        ),

        // Public resources
        num_resources: await countOf(
            db.select({ count: count() }).from(resources)
        ),
        num_resources_sso_enabled: await countOf(
            db
                .select({ count: count() })
                .from(resources)
                .where(eq(resources.sso, true))
        ),
        num_resources_non_http: await countOf(
            db
                .select({ count: count() })
                .from(resources)
                .where(ne(resources.mode, "http"))
        ),
        num_resources_ai_gateway: await countOf(
            db
                .select({ count: count() })
                .from(resources)
                .where(eq(resources.mode, "inference"))
        ),

        // Private resources
        num_private_resources: await countOf(
            db.select({ count: count() }).from(siteResources)
        ),
        num_private_resource_aliases: await countOf(
            db
                .select({ count: count() })
                .from(siteResources)
                .where(isNotNull(siteResources.alias))
        ),
        num_private_resource_hosts: await siteResourceModeCount("host"),
        num_private_resource_cidr: await siteResourceModeCount("cidr"),
        num_private_resource_http: await siteResourceModeCount("http"),
        num_private_resource_ssh: await siteResourceModeCount("ssh"),
        num_private_resources_ai_gateway:
            await siteResourceModeCount("inference"),

        // Clients
        num_user_devices: await countOf(
            db
                .select({ count: count() })
                .from(clients)
                .where(isNotNull(clients.userId))
        ),
        num_machine_clients: await countOf(
            db
                .select({ count: count() })
                .from(clients)
                .where(isNull(clients.userId))
        ),

        // AI gateway
        num_ai_providers: await countOf(
            db.select({ count: count() }).from(aiProviders)
        ),
        num_orgs_with_ai_providers: await countOf(
            db
                .select({ count: countDistinct(aiProviders.orgId) })
                .from(aiProviders)
        ),

        // Activity in the last 7 days
        users_logged_in_7d: await countOf(
            db
                .select({ count: countDistinct(sessions.userId) })
                .from(sessions)
                .where(gte(sessions.issuedAt, sevenDaysAgoMs))
        ),
        users_with_active_session: await countOf(
            db
                .select({ count: countDistinct(sessions.userId) })
                .from(sessions)
                .where(gt(sessions.expiresAt, now))
        ),
        user_devices_connected_7d: await countOf(
            db
                .select({ count: count() })
                .from(clients)
                .where(
                    and(
                        isNotNull(clients.userId),
                        gte(clients.lastPing, sevenDaysAgoSec)
                    )
                )
        ),
        machine_clients_connected_7d: await countOf(
            db
                .select({ count: count() })
                .from(clients)
                .where(
                    and(
                        isNull(clients.userId),
                        gte(clients.lastPing, sevenDaysAgoSec)
                    )
                )
        ),
        sites_connected_7d: await countOf(
            db
                .select({ count: count() })
                .from(sites)
                .where(gte(sites.lastPing, sevenDaysAgoSec))
        ),
        blueprint_runs_7d: await countOf(
            db
                .select({ count: count() })
                .from(blueprints)
                .where(gte(blueprints.createdAt, sevenDaysAgoSec))
        ),
        blueprint_runs_failed_7d: await countOf(
            db
                .select({ count: count() })
                .from(blueprints)
                .where(
                    and(
                        gte(blueprints.createdAt, sevenDaysAgoSec),
                        eq(blueprints.succeeded, false)
                    )
                )
        ),
        ai_requests_7d: await countOf(
            db
                .select({ count: count() })
                .from(aiUsageRecords)
                .where(gte(aiUsageRecords.createdAt, sevenDaysAgoSec))
        ),
        orgs_with_ai_requests_7d: await countOf(
            db
                .select({ count: countDistinct(aiUsageRecords.orgId) })
                .from(aiUsageRecords)
                .where(gte(aiUsageRecords.createdAt, sevenDaysAgoSec))
        )
    };
}

export type EditionProperties = Record<string, string | boolean>;

export async function getEditionProperties(): Promise<EditionProperties> {
    if (build === "enterprise") {
        const status = await license.check();
        return {
            build,
            is_host_licensed: status.isHostLicensed,
            is_license_valid: status.isLicenseValid,
            license_tier: status.tier || "unknown"
        };
    }

    const supporterKey = config.getSupporterData();
    return {
        build,
        supporter_valid: supporterKey?.valid || false,
        supporter_tier: supporterKey?.tier || "None"
    };
}

export type UsageReportInput = {
    reason: ReportReason;
    installTimestamp: number;
    counts: UsageCounts;
    edition: EditionProperties;
    now?: number;
};

/** The properties of one usage_report event. */
export function buildUsageReport(input: UsageReportInput) {
    const now = input.now ?? Date.now();
    return {
        telemetry_version: TELEMETRY_VERSION,
        app_version: APP_VERSION,
        report_reason: input.reason,
        install_timestamp: input.installTimestamp,
        install_age_days: Math.max(
            0,
            Math.floor((now - input.installTimestamp) / DAY_MS)
        ),
        is_release_build: isReleaseVersion(APP_VERSION),
        ...input.edition,
        ...input.counts
    };
}

/** True for a published version like 1.29.0; false for dev or unknown builds. */
export function isReleaseVersion(version: string): boolean {
    return /^\d+\.\d+\.\d+$/.test(version);
}

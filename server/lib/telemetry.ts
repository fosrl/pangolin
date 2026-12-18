import { PostHog } from "posthog-node";
import config from "./config";
import { claimStartupTelemetrySlot, getHostMeta } from "./hostMeta";
import logger from "@server/logger";
import { build } from "@server/build";
import {
    buildUsageReport,
    collectUsageCounts,
    getEditionProperties,
    ReportReason,
    USAGE_REPORT_EVENT
} from "./usageReport";

// One usage_report event a day per server. See usageReport.ts for what it holds.
class TelemetryClient {
    private client: PostHog | null = null;
    private enabled: boolean;
    private intervalId: NodeJS.Timeout | null = null;
    private reportIntervalMs = 24 * 60 * 60 * 1000;
    // A server in a restart loop sends at most one startup report this often
    private startupReportMinIntervalMs = 60 * 60 * 1000;

    constructor() {
        const enabled = config.getRawConfig().app.telemetry.anonymous_usage;
        this.enabled = enabled;
        const dev = process.env.ENVIRONMENT !== "prod";

        if (dev) {
            return;
        }

        if (build === "saas") {
            return;
        }

        if (this.enabled) {
            this.client = new PostHog(
                "phc_QYuATSSZt6onzssWcYJbXLzQwnunIpdGGDTYhzK3VjX",
                {
                    host: "https://telemetry.fossorial.io/relay-O7yI"
                }
            );

            process.on("exit", () => {
                this.client?.shutdown();
            });

            this.sendStartupReport().catch((err) => {
                logger.error("Failed to send startup usage report:", err);
            });

            this.intervalId = setInterval(() => {
                this.sendUsageReport("scheduled").catch((err) => {
                    logger.error("Failed to send usage report:", err);
                });
            }, this.reportIntervalMs);

            logger.info(
                "Pangolin gathers anonymous usage data to help us better understand how the software is used and guide future improvements and feature development. You can find more details, including instructions for opting out of this anonymous data collection, at: https://docs.pangolin.net/telemetry"
            );
        } else if (!this.enabled) {
            logger.info(
                "Analytics usage statistics collection is disabled. If you enable this, you can help us make Pangolin better for everyone. Learn more at: https://docs.pangolin.net/telemetry"
            );
        }
    }

    private async sendStartupReport() {
        if (!this.enabled || !this.client) return;

        const allowed = await claimStartupTelemetrySlot(
            this.startupReportMinIntervalMs
        );
        if (!allowed) {
            logger.debug(
                "Skipping startup usage report: one was sent within the last hour"
            );
            return;
        }

        await this.sendUsageReport("startup");
    }

    private async sendUsageReport(reason: ReportReason) {
        if (!this.enabled || !this.client) return;

        const hostMeta = await getHostMeta();
        if (!hostMeta) {
            logger.warn("Telemetry: host meta not found, skipping report");
            return;
        }

        const properties = buildUsageReport({
            reason,
            installTimestamp: hostMeta.createdAt,
            counts: await collectUsageCounts(),
            edition: await getEditionProperties()
        });

        this.client.capture({
            distinctId: hostMeta.hostMetaId,
            event: USAGE_REPORT_EVENT,
            properties: {
                ...properties,
                // Servers are not people: don't create PostHog person profiles
                $process_person_profile: false
            }
        });

        logger.debug("Sent usage report", { reason });
    }

    shutdown() {
        if (this.intervalId) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }

        if (this.enabled && this.client) {
            this.client.shutdown();
        }
    }
}

let telemetryClient!: TelemetryClient;

export function initTelemetryClient() {
    if (!telemetryClient) {
        telemetryClient = new TelemetryClient();
    }
    return telemetryClient;
}

export default telemetryClient;

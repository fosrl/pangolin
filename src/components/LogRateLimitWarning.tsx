"use client";

import ActionBanner from "@app/components/ActionBanner";
import { Button } from "@app/components/ui/button";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { build } from "@server/build";
import {
    LOG_RATE_LIMITS,
    wasRecentlyRateLimited,
    type RateLimitedLogType
} from "@server/lib/billing/logRateLimits";
import { ArrowRight, Gauge } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

type LogRateLimitWarningProps = {
    orgId: string;
    logType: RateLimitedLogType;
    logTypeLabel: string;
    /** The org's `*RateLimitedAt` value for this log type, in epoch seconds. */
    rateLimitedAt: number | null | undefined;
};

/**
 * Shown on a log page while the org has recently had logs of this type
 * dropped for going over its log rate limit. Cloud only.
 */
export function LogRateLimitWarning({
    orgId,
    logType,
    logTypeLabel,
    rateLimitedAt
}: LogRateLimitWarningProps) {
    const t = useTranslations();
    const { isActive, subscriptionTier } = usePaidStatus();

    if (build !== "saas" || !wasRecentlyRateLimited(rateLimitedAt)) {
        return null;
    }

    const isPaid = Boolean(isActive && subscriptionTier);

    return (
        <ActionBanner
            variant="warning"
            title={t("logRateLimitWarningTitle")}
            titleIcon={<Gauge className="w-5 h-5" />}
            description={
                isPaid
                    ? t("logRateLimitWarningPaidDescription", {
                          logType: logTypeLabel
                      })
                    : t("logRateLimitWarningFreeDescription", {
                          logType: logTypeLabel,
                          limit: LOG_RATE_LIMITS.free[logType]
                      })
            }
            actions={
                isPaid ? (
                    <Link
                        href="https://pangolin.net/contact"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <Button variant="outline" className="gap-2">
                            {t("logRateLimitWarningContactSupport")}
                            <ArrowRight className="size-4" />
                        </Button>
                    </Link>
                ) : (
                    <Link href={`/${orgId}/settings/billing`}>
                        <Button variant="outline" className="gap-2">
                            {t("logRateLimitWarningUpgrade")}
                            <ArrowRight className="size-4" />
                        </Button>
                    </Link>
                )
            }
        />
    );
}

export default LogRateLimitWarning;

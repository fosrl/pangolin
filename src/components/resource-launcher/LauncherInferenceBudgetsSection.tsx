"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
    BudgetGroups,
    BudgetHeadroomSummary,
    budgetNeedsAttention
} from "@app/components/AiBudgetDisplay";
import {
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { launcherQueries } from "@app/lib/queries";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

export type LauncherInferenceBudgetParams =
    | { resourceType: "public"; resourceId: number }
    | { resourceType: "site"; siteResourceId: number };

/**
 * Limits on the signed-in user's requests through an inference gateway:
 * a one-line answer to "how much more can I use?", then the limits behind
 * it, split into the user's own and shared ones. Model limits are shown
 * next to each model in the Available Models section instead. Renders
 * nothing when there are no limits.
 */
export function LauncherInferenceBudgetsSection({
    orgId,
    params
}: {
    orgId: string;
    params: LauncherInferenceBudgetParams;
}) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const { data } = useQuery(launcherQueries.aiBudgets(orgId, params));
    const [expanded, setExpanded] = useState<boolean | null>(null);

    const budgets = data?.budgets ?? [];
    if (!data || budgets.length === 0) {
        return null;
    }

    // Open by default only when a limit is close to or past its amount.
    const open = expanded ?? budgets.some(budgetNeedsAttention);

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("resourceLauncherBudgets")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("resourceLauncherBudgetsDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <div className="space-y-4">
                    {data.headroom.length > 0 ? (
                        <BudgetHeadroomSummary
                            headroom={data.headroom}
                            budgets={budgets}
                            context={
                                params.resourceType === "public"
                                    ? "gatewayWithKey"
                                    : "gateway"
                            }
                        />
                    ) : (
                        <p className="font-medium">
                            {t("resourceLauncherBudgetsNoHardLimits")}
                        </p>
                    )}
                    {data.hasNarrowerLimits ? (
                        <p className="text-sm text-muted-foreground">
                            {t("resourceLauncherBudgetsNarrower")}
                        </p>
                    ) : null}
                    {open ? <BudgetGroups budgets={budgets} /> : null}
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto px-0"
                        onClick={() => setExpanded(!open)}
                    >
                        {open
                            ? t("resourceLauncherBudgetsHide")
                            : t("resourceLauncherBudgetsShow", {
                                  count: budgets.length
                              })}
                    </Button>
                </div>
            </SettingsSectionBody>
            {/* Public gateways already link to the keys page from their API
                Keys section; private ones have no such section. */}
            {params.resourceType === "site" &&
            !env.flags.disableVirtualApiKeysUi ? (
                <SettingsSectionFooter>
                    <Button variant="outline" asChild>
                        <Link href={`/${orgId}/keys`}>
                            {t("resourceLauncherApiKeysViewAll")}
                            <ArrowRight className="ml-2 size-4" />
                        </Link>
                    </Button>
                </SettingsSectionFooter>
            ) : null}
        </SettingsSection>
    );
}

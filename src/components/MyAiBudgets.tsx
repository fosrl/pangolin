"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
    BudgetGroups,
    BudgetHeadroomSummary,
    BudgetMeter
} from "@app/components/AiBudgetDisplay";
import { launcherQueries } from "@app/lib/queries";
import { cn } from "@app/lib/cn";

/**
 * Under the personal key: how much more it can use, then the limits behind
 * that, split into the personal key's own limits and the user's role limits
 * (shared with everyone in the role). Attributed key limits are shown in
 * each attributed key's card instead. Also says, once for the whole page,
 * that gateways can have their own limits, which none of the numbers here
 * include. Renders nothing when the user has no limits at all.
 */
export function PersonalKeyBudgets({
    orgId,
    virtualApiKeyId,
    className
}: {
    orgId: string;
    virtualApiKeyId: string;
    className?: string;
}) {
    const t = useTranslations();
    const { data } = useQuery(launcherQueries.myAiBudgets(orgId));
    const headroom =
        data?.keys.find((k) => k.virtualApiKeyId === virtualApiKeyId)
            ?.headroom ?? [];
    const budgets = (data?.budgets ?? []).filter(
        (b) =>
            b.scope === "role" ||
            (b.scope === "virtualApiKey" &&
                b.virtualApiKeyId === virtualApiKeyId)
    );

    if ((data?.budgets ?? []).length === 0) {
        return null;
    }

    return (
        <div className={cn("w-full space-y-6 text-left", className)}>
            <div className="space-y-2">
                <BudgetHeadroomSummary
                    headroom={headroom}
                    budgets={data?.budgets ?? []}
                    context="anyGateway"
                />
                <p className="text-sm text-muted-foreground">
                    {t("myAiBudgetsGatewayCaveat")}
                </p>
            </div>
            {budgets.length > 0 ? (
                <BudgetGroups
                    budgets={budgets}
                    sharedNote={t("myAiBudgetsSharedNote")}
                />
            ) : null}
        </div>
    );
}

/**
 * An attributed key's summary plus a meter for each limit set on that key.
 * Renders nothing when the key has no limits and no role limit applies.
 */
export function AttributedKeyBudgets({
    orgId,
    virtualApiKeyId,
    className
}: {
    orgId: string;
    virtualApiKeyId: string;
    className?: string;
}) {
    const { data } = useQuery(launcherQueries.myAiBudgets(orgId));
    const headroom =
        data?.keys.find((k) => k.virtualApiKeyId === virtualApiKeyId)
            ?.headroom ?? [];
    const keyBudgets = (data?.budgets ?? []).filter(
        (b) =>
            b.scope === "virtualApiKey" && b.virtualApiKeyId === virtualApiKeyId
    );

    if (headroom.length === 0 && keyBudgets.length === 0) {
        return null;
    }

    return (
        <div className={className}>
            <div className="space-y-4">
                <BudgetHeadroomSummary
                    headroom={headroom}
                    budgets={data?.budgets ?? []}
                    context="anyGateway"
                />
                {keyBudgets.map((budget) => (
                    <BudgetMeter
                        key={budget.budgetId}
                        budget={budget}
                        showLabel={false}
                    />
                ))}
            </div>
        </div>
    );
}

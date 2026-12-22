"use client";

import { useTranslations } from "next-intl";
import { Progress } from "@app/components/ui/progress";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger
} from "@app/components/ui/tooltip";
import { cn } from "@app/lib/cn";
import type {
    AiBudgetHeadroom,
    AiBudgetView
} from "@server/routers/aiBudget/types";

const usdFormatter = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

const tokenFormatter = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 0
});

export function formatBudgetAmount(
    value: number,
    unit: AiBudgetView["unit"]
): string {
    return unit === "usd"
        ? usdFormatter.format(value)
        : tokenFormatter.format(value);
}

/** Share of the budget used, 0-100. */
export function budgetPercent(budget: AiBudgetView): number {
    return budget.amount > 0
        ? Math.min(100, (budget.used / budget.amount) * 100)
        : 100;
}

/** At 80% of the limit or over. */
export function budgetNeedsAttention(budget: AiBudgetView): boolean {
    return budgetPercent(budget) >= 80;
}

export function useBudgetLabel() {
    const t = useTranslations();
    return (budget: AiBudgetView): string => {
        switch (budget.scope) {
            case "virtualApiKey":
                return budget.personal
                    ? t("myAiBudgetsLabelPersonalKey")
                    : budget.keyName || t("myVirtualApiKeysUnnamed");
            case "role":
                return t("myAiBudgetsLabelRole", { roleName: budget.roleName });
            case "resource":
                return t("resourceLauncherBudgetResource");
            case "provider":
                return t("resourceLauncherBudgetProvider", {
                    providerName: budget.providerName
                });
            case "model":
                return t("resourceLauncherBudgetModel", {
                    modelKey: budget.modelKey,
                    providerName: budget.providerName
                });
        }
    };
}

function WindowLabel({ period }: { period: AiBudgetView["period"] }) {
    const t = useTranslations();
    const labels: Record<AiBudgetView["period"], string> = {
        hourly: t("myAiBudgetsWindowHourly"),
        daily: t("myAiBudgetsWindowDaily"),
        weekly: t("myAiBudgetsWindowWeekly"),
        monthly: t("myAiBudgetsWindowMonthly"),
        yearly: t("myAiBudgetsWindowYearly"),
        lifetime: t("myAiBudgetsWindowLifetime")
    };

    if (period === "lifetime") {
        return <span>{labels[period]}</span>;
    }

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className="cursor-help underline decoration-dotted underline-offset-2">
                    {labels[period]}
                </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
                {t("myAiBudgetsWindowHelp")}
            </TooltipContent>
        </Tooltip>
    );
}

export function BudgetMeter({
    budget,
    showLabel = true
}: {
    budget: AiBudgetView;
    showLabel?: boolean;
}) {
    const t = useTranslations();
    const labelFor = useBudgetLabel();

    const percent = budgetPercent(budget);
    const exceeded = budget.used >= budget.amount;
    const soft = budget.enforcement === "soft";
    const variant = exceeded
        ? soft
            ? "warning"
            : "danger"
        : percent >= 80
          ? "warning"
          : "default";

    const used = formatBudgetAmount(budget.used, budget.unit);
    const amount = formatBudgetAmount(budget.amount, budget.unit);
    const remaining = formatBudgetAmount(budget.remaining, budget.unit);

    let status: string;
    if (!exceeded) {
        status =
            budget.unit === "tokens"
                ? t("myAiBudgetsRemainingTokens", {
                      remaining,
                      count: budget.remaining
                  })
                : t("myAiBudgetsRemaining", { remaining });
    } else if (soft) {
        status = t("myAiBudgetsExhaustedSoft");
    } else if (budget.shared) {
        status = t("myAiBudgetsExhaustedHardShared");
    } else {
        status = t("myAiBudgetsExhaustedHard");
    }

    return (
        <div className="space-y-1.5">
            {showLabel ? (
                <div className="flex items-center gap-2 text-sm">
                    <span className="font-medium">{labelFor(budget)}</span>
                    {soft ? (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="cursor-help rounded border px-1.5 text-xs text-muted-foreground">
                                    {t("myAiBudgetsAlertOnly")}
                                </span>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-64">
                                {t("myAiBudgetsAlertOnlyHelp")}
                            </TooltipContent>
                        </Tooltip>
                    ) : null}
                </div>
            ) : null}
            <div className="flex items-baseline justify-between gap-3 text-sm">
                <span>
                    <span>
                        {budget.unit === "tokens"
                            ? t("myAiBudgetsUsageTokens", {
                                  used,
                                  amount,
                                  count: budget.amount
                              })
                            : t("myAiBudgetsUsage", { used, amount })}
                    </span>{" "}
                    <span className="text-muted-foreground">
                        · <WindowLabel period={budget.period} />
                    </span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                    {Math.round(percent)}%
                </span>
            </div>
            <Progress value={percent} variant={variant} />
            <p
                className={cn(
                    "text-xs text-muted-foreground",
                    exceeded && !soft && "text-destructive",
                    exceeded && soft && "text-yellow-600 dark:text-yellow-500"
                )}
            >
                {status}
            </p>
        </div>
    );
}

/**
 * The answer to "how much more can I use?": the smallest amount left
 * across the hard limits that apply, one line per unit, naming the limit
 * that sets it. When any of them is used up, says requests are blocked
 * instead.
 *
 * `context` says which limits the number covers, so the same key showing a
 * different amount on the keys page and on a gateway doesn't read as a
 * contradiction:
 * - "anyGateway": a key's own and role limits, on the keys page;
 * - "gatewayWithKey": a public gateway, used with the personal key;
 * - "gateway": a private gateway, which is used without a key.
 */
export type BudgetHeadroomContext = "anyGateway" | "gatewayWithKey" | "gateway";

export function BudgetHeadroomSummary({
    headroom,
    budgets,
    context,
    className
}: {
    headroom: AiBudgetHeadroom[];
    budgets: AiBudgetView[];
    context: BudgetHeadroomContext;
    className?: string;
}) {
    const t = useTranslations();
    const labelFor = useBudgetLabel();

    function headroomText(h: AiBudgetHeadroom): string {
        const amount = formatBudgetAmount(h.remaining, h.unit);
        const tokens = h.unit === "tokens";
        const values = { amount, count: h.remaining };
        switch (context) {
            case "anyGateway":
                return tokens
                    ? t("myAiBudgetsHeadroomAnyGatewayTokens", values)
                    : t("myAiBudgetsHeadroomAnyGateway", values);
            case "gatewayWithKey":
                return tokens
                    ? t("resourceLauncherBudgetsHeadroomWithKeyTokens", values)
                    : t("resourceLauncherBudgetsHeadroomWithKey", values);
            case "gateway":
                return tokens
                    ? t("resourceLauncherBudgetsHeadroomTokens", values)
                    : t("resourceLauncherBudgetsHeadroom", values);
        }
    }

    if (headroom.length === 0) {
        return null;
    }

    const byId = new Map(budgets.map((b) => [b.budgetId, b]));
    const blocked = headroom.filter((h) => h.remaining <= 0);

    if (blocked.length > 0) {
        return (
            <div className={cn("space-y-0.5", className)}>
                <p className="font-medium text-destructive">
                    {t("myAiBudgetsBlocked")}
                </p>
                {blocked.map((h) => {
                    const budget = byId.get(h.limitingBudgetId);
                    return budget ? (
                        <p
                            key={h.unit}
                            className="text-sm text-muted-foreground"
                        >
                            {t("myAiBudgetsBlockedBy", {
                                label: labelFor(budget)
                            })}
                        </p>
                    ) : null;
                })}
            </div>
        );
    }

    return (
        <div className={cn("space-y-2", className)}>
            {headroom.map((h) => {
                const budget = byId.get(h.limitingBudgetId);
                return (
                    <div key={h.unit} className="space-y-0.5">
                        <p className="font-medium">{headroomText(h)}</p>
                        {budget ? (
                            <p className="text-sm text-muted-foreground">
                                {budget.shared
                                    ? t("myAiBudgetsLimitedByShared", {
                                          label: labelFor(budget)
                                      })
                                    : t("myAiBudgetsLimitedBy", {
                                          label: labelFor(budget)
                                      })}
                            </p>
                        ) : null}
                    </div>
                );
            })}
            {headroom.length > 1 ? (
                <p className="text-sm text-muted-foreground">
                    {t("myAiBudgetsFirstToRunOut")}
                </p>
            ) : null}
        </div>
    );
}

/**
 * Meters split into the user's own limits and limits shared with others,
 * so pooled usage isn't mistaken for the user's own spending.
 */
export function BudgetGroups({
    budgets,
    sharedNote
}: {
    budgets: AiBudgetView[];
    /** Shown under the "Shared limits" heading. */
    sharedNote?: string;
}) {
    const t = useTranslations();
    const own = budgets.filter((b) => !b.shared);
    const shared = budgets.filter((b) => b.shared);

    const groups = [
        {
            key: "own",
            title: t("myAiBudgetsYourLimits"),
            note: undefined,
            budgets: own
        },
        {
            key: "shared",
            title: "",
            note: undefined,
            budgets: shared
        }
    ].filter((g) => g.budgets.length > 0);

    return (
        <div className="space-y-6">
            {groups.map((group) => (
                <div key={group.key} className="space-y-3">
                    <div className="space-y-1">
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            {group.title}
                        </p>
                        {group.note ? (
                            <p className="text-xs text-muted-foreground">
                                {group.note}
                            </p>
                        ) : null}
                    </div>
                    <div className="grid gap-6 md:grid-cols-2">
                        {group.budgets.map((budget) => (
                            <BudgetMeter
                                key={budget.budgetId}
                                budget={budget}
                            />
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

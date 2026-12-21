"use client";

import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import {
    DataTable,
    type ExtendedColumnDef
} from "@app/components/ui/data-table";
import type {
    AiGovernanceOverviewRow,
    AiGovernanceScopeType
} from "@server/routers/aiGovernance/types";
import { ArrowRight, ArrowUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

type AiGovernanceTableProps = {
    orgId: string;
    rows: AiGovernanceOverviewRow[];
};

/** Where a scope's AI settings are configured, or null if not in the UI. */
function scopeHref(orgId: string, row: AiGovernanceOverviewRow): string | null {
    const base = `/${orgId}/settings`;
    switch (row.scopeType) {
        case "role":
            return `${base}/access/roles/${row.scopeId}/ai`;
        case "provider":
            return `${base}/ai-providers/${row.niceId}/guardrails`;
        case "model":
            return `${base}/ai-providers/${row.niceId}/models?model=${row.scopeId}&tab=guardrails`;
        case "resource":
            return `${base}/resources/public/${row.niceId}/guardrails`;
        case "siteResource":
            return `${base}/resources/private/${row.niceId}/guardrails`;
        case "virtualApiKey":
            return `${base}/virtual-api-keys/keys?edit=${row.scopeId}&tab=guardrails`;
        case "org":
            return null;
    }
}

export default function AiGovernanceTable({
    orgId,
    rows
}: AiGovernanceTableProps) {
    const t = useTranslations();
    const router = useRouter();
    const [isRefreshing, startRefresh] = useTransition();

    const scopeLabels: Record<AiGovernanceScopeType, string> = {
        org: t("aiGovernanceScopeOrg"),
        role: t("aiGovernanceScopeRole"),
        provider: t("aiGovernanceScopeProvider"),
        model: t("aiGovernanceScopeModel"),
        resource: t("aiGovernanceScopeResource"),
        siteResource: t("aiGovernanceScopeSiteResource"),
        virtualApiKey: t("aiGovernanceScopeVirtualApiKey")
    };

    const unitLabel = (unit: string) =>
        unit === "usd" ? t("aiBudgetUnitUsd") : t("aiBudgetUnitTokens");

    const periodLabels: Record<string, string> = {
        hourly: t("aiBudgetPeriodHourly"),
        daily: t("aiBudgetPeriodDaily"),
        weekly: t("aiBudgetPeriodWeekly"),
        monthly: t("aiBudgetPeriodMonthly"),
        yearly: t("aiBudgetPeriodYearly"),
        lifetime: t("aiBudgetPeriodLifetime")
    };

    const none = <span className="text-muted-foreground">-</span>;

    const columns: ExtendedColumnDef<AiGovernanceOverviewRow>[] = [
        {
            accessorKey: "name",
            enableHiding: false,
            friendlyName: t("aiGovernanceScope"),
            header: ({ column }) => (
                <Button
                    variant="ghost"
                    onClick={() =>
                        column.toggleSorting(column.getIsSorted() === "asc")
                    }
                >
                    {t("aiGovernanceScope")}
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                </Button>
            ),
            cell: ({ row }) => {
                const r = row.original;
                return (
                    <div className="flex flex-col gap-0.5">
                        <span className="font-medium">
                            {r.scopeType === "org"
                                ? t("aiGovernanceScopeOrgName")
                                : r.name}
                        </span>
                        {r.providerName && (
                            <span className="text-xs text-muted-foreground">
                                {r.providerName}
                            </span>
                        )}
                    </div>
                );
            }
        },
        {
            id: "type",
            accessorFn: (r) => scopeLabels[r.scopeType],
            friendlyName: t("type"),
            header: () => <span className="p-3">{t("type")}</span>,
            cell: ({ row }) => (
                <Badge variant="secondary">
                    {scopeLabels[row.original.scopeType]}
                </Badge>
            )
        },
        {
            id: "apps",
            friendlyName: t("aiGovernanceColumnApps"),
            header: () => (
                <span className="p-3">{t("aiGovernanceColumnApps")}</span>
            ),
            cell: ({ row }) => {
                const apps = row.original.apps;
                if (!apps) return none;
                const parts: string[] = [];
                if (apps.blocked) {
                    parts.push(
                        t("aiGovernanceAppsBlocked", { count: apps.blocked })
                    );
                }
                if (apps.guarded) {
                    parts.push(
                        t("aiGovernanceAppsGuarded", { count: apps.guarded })
                    );
                }
                if (apps.routed) {
                    parts.push(
                        t("aiGovernanceAppsRouted", { count: apps.routed })
                    );
                }
                if (apps.requireApproval) {
                    parts.push(t("aiGovernanceAppsApproval"));
                }
                return (
                    <div className="flex flex-col gap-1">
                        {!apps.enabled && (
                            <Badge variant="outline" className="w-fit">
                                {t("disabled")}
                            </Badge>
                        )}
                        <span>{parts.join(", ") || "-"}</span>
                    </div>
                );
            }
        },
        {
            id: "budgets",
            friendlyName: t("aiGovernanceColumnBudgets"),
            header: () => (
                <span className="p-3">{t("aiGovernanceColumnBudgets")}</span>
            ),
            cell: ({ row }) => {
                const budgets = row.original.budgets;
                if (budgets.length === 0) return none;
                return (
                    <div className="flex flex-col gap-0.5">
                        {budgets.map((b) => (
                            <span
                                key={b.budgetId}
                                className={
                                    b.enabled
                                        ? undefined
                                        : "text-muted-foreground"
                                }
                            >
                                {t("aiGovernanceBudgetSummary", {
                                    amount: b.amount,
                                    unit: unitLabel(b.unit),
                                    period: periodLabels[b.period] ?? b.period
                                })}
                            </span>
                        ))}
                    </div>
                );
            }
        },
        {
            id: "guardrails",
            friendlyName: t("aiGuardrailsTitle"),
            header: () => <span className="p-3">{t("aiGuardrailsTitle")}</span>,
            cell: ({ row }) => {
                const g = row.original.guardrails;
                if (!g) return none;
                const parts: string[] = [];
                if (g.secretsEnabled) parts.push(t("aiSecretsDetection"));
                if (g.piiDetectorCount) {
                    parts.push(
                        t("aiPiiDetectorCount", { count: g.piiDetectorCount })
                    );
                }
                if (g.regexRuleCount) {
                    parts.push(
                        t("aiRegexRuleCount", { count: g.regexRuleCount })
                    );
                }
                return (
                    <div className="flex flex-col gap-1">
                        {!g.enabled && (
                            <Badge variant="outline" className="w-fit">
                                {t("disabled")}
                            </Badge>
                        )}
                        <span>{parts.join(", ") || "-"}</span>
                    </div>
                );
            }
        },
        {
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const href = scopeHref(orgId, row.original);
                if (!href) return null;
                return (
                    <div className="flex items-center justify-end">
                        <Link href={href}>
                            <Button variant="outline">
                                {t("aiGovernanceConfigure")}
                                <ArrowRight className="ml-2 w-4 h-4" />
                            </Button>
                        </Link>
                    </div>
                );
            }
        }
    ];

    return (
        <DataTable
            columns={columns}
            data={rows}
            persistPageSize="ai-governance-table"
            title={t("aiGovernanceTableTitle")}
            searchPlaceholder={t("aiGovernanceSearch")}
            searchColumn="name"
            addButtonText={t("aiGovernanceAdd")}
            addActions={[
                {
                    label: t("aiGovernanceScopeRole"),
                    onSelect: () =>
                        router.push(`/${orgId}/settings/access/roles?create=1`)
                },
                {
                    label: t("aiGovernanceScopeProvider"),
                    onSelect: () =>
                        router.push(`/${orgId}/settings/ai-providers/create`)
                },
                {
                    label: t("aiGovernanceAddPublicGateway"),
                    onSelect: () =>
                        router.push(
                            `/${orgId}/settings/resources/public/create?type=inference`
                        )
                },
                {
                    label: t("aiGovernanceAddPrivateGateway"),
                    onSelect: () =>
                        router.push(
                            `/${orgId}/settings/resources/private/create?mode=inference`
                        )
                },
                {
                    label: t("aiGovernanceScopeVirtualApiKey"),
                    onSelect: () =>
                        router.push(
                            `/${orgId}/settings/virtual-api-keys/keys?create=1`
                        )
                }
            ]}
            onRefresh={() => startRefresh(() => router.refresh())}
            isRefreshing={isRefreshing}
            enableColumnVisibility={true}
            stickyLeftColumn="name"
            stickyRightColumn="actions"
        />
    );
}

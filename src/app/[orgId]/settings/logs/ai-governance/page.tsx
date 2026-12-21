"use client";

import { ColumnFilterButton } from "@app/components/ColumnFilterButton";
import { DateTimeValue } from "@app/components/DateTimePicker";
import { LogDataTable } from "@app/components/LogDataTable";
import LogRetentionWarning from "@app/components/LogRetentionWarning";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { Timestamp } from "@app/components/Timestamp";
import { Badge } from "@app/components/ui/badge";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { useStoredPageSize } from "@app/hooks/useStoredPageSize";
import { toast } from "@app/hooks/useToast";
import {
    AI_APP_CATALOG,
    AI_GATEWAY_LOG_APP_ID,
    getAiApp
} from "@app/lib/aiAppCatalog";
import { createApiClient } from "@app/lib/api";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { logQueries } from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    AI_GOVERNANCE_LOG_ACTIONS,
    type AiGovernanceLogAction,
    type AiGovernanceLogRow
} from "@server/routers/aiGovernance/types";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import axios from "axios";
import { Laptop, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

type Filters = {
    action?: string;
    appId?: string;
};

function toIso(value: DateTimeValue, upToNow: boolean): string | undefined {
    if (!value?.date) return undefined;
    const dt = new Date(value.date);
    if (value.time) {
        const [h, m, s] = value.time.split(":").map(Number);
        dt.setHours(h, m, s || 0);
    } else if (upToNow) {
        const now = new Date();
        dt.setHours(
            now.getHours(),
            now.getMinutes(),
            now.getSeconds(),
            now.getMilliseconds()
        );
    }
    return dt.toISOString();
}

export default function AiGovernanceLogsPage() {
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const t = useTranslations();
    const { orgId } = useParams();
    const searchParams = useSearchParams();
    const { org } = useOrgContext();
    const { isPaidUser } = usePaidStatus();
    const enabled = isPaidUser(tierMatrix.aiGovernance);

    const [isExporting, startTransition] = useTransition();

    const [filters, setFilters] = useState<Filters>({
        action: searchParams.get("action") || undefined,
        appId: searchParams.get("appId") || undefined
    });

    const [currentPage, setCurrentPage] = useState(0);
    const [pageSize, setPageSize] = useStoredPageSize("ai-governance-logs", 20);

    const [dateRange, setDateRange] = useState<{
        startDate: DateTimeValue;
        endDate: DateTimeValue;
    }>({
        startDate: { date: getSevenDaysAgo() },
        endDate: { date: new Date() }
    });

    const queryFilters = useMemo(
        () => ({
            timeStart: toIso(dateRange.startDate, false),
            timeEnd: toIso(dateRange.endDate, true),
            page: currentPage,
            pageSize,
            appId: filters.appId,
            action: filters.action
        }),
        [dateRange, currentPage, pageSize, filters]
    );

    const { data, isFetching, isLoading, refetch } = useQuery({
        ...logQueries.aiGovernance({
            orgId: orgId as string,
            filters: queryFilters
        }),
        enabled
    });

    const rows = data?.log ?? [];
    const totalCount = data?.pagination?.total ?? 0;

    const handleFilterChange = (
        filterType: keyof Filters,
        value: string | undefined
    ) => {
        const newFilters = { ...filters, [filterType]: value };
        setFilters(newFilters);
        setCurrentPage(0);
        const params = new URLSearchParams(searchParams);
        for (const [key, v] of Object.entries(newFilters)) {
            if (v) params.set(key, v);
            else params.delete(key);
        }
        router.replace(`?${params.toString()}`, { scroll: false });
    };

    const actionLabel = (action: AiGovernanceLogAction) => {
        switch (action) {
            case "allowed":
                return t("aiGovernanceLogAllowed");
            case "blocked":
                return t("aiGovernanceLogBlocked");
            case "redacted":
                return t("aiGovernanceLogRedacted");
            case "detected":
                return t("aiGovernanceLogDetected");
            case "pending":
                return t("aiGovernanceLogPending");
            case "upstream":
                return t("aiGovernanceLogUpstream");
        }
    };

    const exportData = async () => {
        try {
            const { page, pageSize, ...params } = queryFilters;
            const response = await api.get(
                `/org/${orgId}/logs/ai-governance/export`,
                { responseType: "blob", params }
            );
            const url = window.URL.createObjectURL(new Blob([response.data]));
            const link = document.createElement("a");
            link.href = url;
            const epoch = Math.floor(Date.now() / 1000);
            link.setAttribute(
                "download",
                `ai-governance-logs-${orgId}-${epoch}.csv`
            );
            document.body.appendChild(link);
            link.click();
            link.parentNode?.removeChild(link);
        } catch (error) {
            let apiErrorMessage: string | null = null;
            if (axios.isAxiosError(error) && error.response) {
                const body = error.response.data;
                if (body instanceof Blob && body.type === "application/json") {
                    const errorData = JSON.parse(await body.text());
                    apiErrorMessage = errorData.message;
                }
            }
            toast({
                title: t("error"),
                description: apiErrorMessage ?? t("exportError"),
                variant: "destructive"
            });
        }
    };

    const columns: ColumnDef<AiGovernanceLogRow>[] = [
        {
            accessorKey: "timestamp",
            header: () => <span className="px-2">{t("timestamp")}</span>,
            cell: ({ row }) => (
                <div className="whitespace-nowrap">
                    <Timestamp
                        value={row.original.timestamp}
                        unit="s"
                        display="absolute"
                    />
                </div>
            )
        },
        {
            accessorKey: "appId",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={[
                            {
                                value: AI_GATEWAY_LOG_APP_ID,
                                label: t("aiGovernanceLogGateway")
                            },
                            ...AI_APP_CATALOG.map((app) => ({
                                value: app.id,
                                label: app.name
                            }))
                        ]}
                        label={t("aiGovernanceLogApp")}
                        selectedValue={filters.appId}
                        onValueChange={(value) =>
                            handleFilterChange("appId", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => (
                <span className="whitespace-nowrap">
                    {row.original.appId === AI_GATEWAY_LOG_APP_ID
                        ? t("aiGovernanceLogGateway")
                        : (getAiApp(row.original.appId)?.name ??
                          row.original.appId)}
                </span>
            )
        },
        {
            accessorKey: "action",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={AI_GOVERNANCE_LOG_ACTIONS.map((action) => ({
                            value: action,
                            label: actionLabel(action)
                        }))}
                        label={t("aiGovernanceLogAction")}
                        selectedValue={filters.action}
                        onValueChange={(value) =>
                            handleFilterChange("action", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => actionLabel(row.original.action)
        },
        {
            accessorKey: "rules",
            header: () => (
                <span className="px-2">{t("aiGovernanceLogRules")}</span>
            ),
            cell: ({ row }) =>
                row.original.rules.length === 0 ? (
                    <span className="text-xs text-muted-foreground">-</span>
                ) : (
                    <div className="flex flex-wrap gap-1">
                        {row.original.rules.map((rule) => (
                            <Badge key={rule} variant="secondary">
                                {rule}
                            </Badge>
                        ))}
                    </div>
                )
        },
        {
            accessorKey: "host",
            header: () => (
                <span className="px-2">{t("aiGovernanceLogHost")}</span>
            ),
            cell: ({ row }) => (
                <span className="whitespace-nowrap font-mono text-xs">
                    {row.original.host ?? "-"}
                </span>
            )
        },
        {
            accessorKey: "clientName",
            header: () => <span className="px-2">{t("dnsLogsClient")}</span>,
            cell: ({ row }) =>
                row.original.clientName ? (
                    <span className="flex items-center gap-1 whitespace-nowrap">
                        <Laptop className="h-4 w-4" />
                        {row.original.clientName}
                    </span>
                ) : (
                    <span className="text-xs text-muted-foreground">-</span>
                )
        },
        {
            accessorKey: "userEmail",
            header: () => <span className="px-2">{t("dnsLogsUser")}</span>,
            cell: ({ row }) => {
                const { userEmail, userId } = row.original;
                if (!userEmail && !userId) {
                    return (
                        <span className="text-xs text-muted-foreground">-</span>
                    );
                }
                return (
                    <span className="flex items-center gap-1 whitespace-nowrap">
                        <User className="h-4 w-4" />
                        {userEmail ?? userId}
                    </span>
                );
            }
        },
        {
            accessorKey: "count",
            header: () => <span className="px-2">{t("dnsLogsCount")}</span>,
            cell: ({ row }) => row.original.count.toLocaleString()
        }
    ];

    return (
        <>
            <SettingsSectionTitle
                title={t("aiGovernanceLogsTitle")}
                description={t("aiGovernanceLogsDescription")}
            />

            <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />

            {org.org.settingsLogRetentionDaysAiGovernance === 0 && (
                <LogRetentionWarning
                    orgId={orgId as string}
                    logTypeLabel={t("aiGovernanceLogsTitle")}
                />
            )}

            <LogDataTable
                columns={columns}
                data={rows}
                title={t("aiGovernanceLogsTitle")}
                onRefresh={() => {
                    if (dateRange.endDate?.date && !dateRange.endDate.time) {
                        setDateRange((prev) => ({
                            ...prev,
                            endDate: { date: new Date() }
                        }));
                    } else {
                        refetch();
                    }
                }}
                isRefreshing={isFetching}
                onExport={() => startTransition(exportData)}
                isExporting={isExporting}
                onDateRangeChange={(startDate, endDate) => {
                    setDateRange({ startDate, endDate });
                    setCurrentPage(0);
                }}
                dateRange={{
                    start: dateRange.startDate,
                    end: dateRange.endDate
                }}
                defaultSort={{ id: "timestamp", desc: true }}
                totalCount={totalCount}
                currentPage={currentPage}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                onPageSizeChange={(size) => {
                    setPageSize(size);
                    setCurrentPage(0);
                }}
                isLoading={isLoading}
                disabled={!enabled}
                rowAllowed={(row) =>
                    row.action === "allowed" ||
                    row.action === "upstream" ||
                    row.action === "detected"
                }
            />
        </>
    );
}

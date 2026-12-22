"use client";

import { ColumnFilterButton } from "@app/components/ColumnFilterButton";
import { DateTimeValue } from "@app/components/DateTimePicker";
import { LogDataTable } from "@app/components/LogDataTable";
import LogRetentionWarning from "@app/components/LogRetentionWarning";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { Timestamp } from "@app/components/Timestamp";
import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { useStoredPageSize } from "@app/hooks/useStoredPageSize";
import { toast } from "@app/hooks/useToast";
import { AI_APP_CATALOG, getAiApp } from "@app/lib/aiAppCatalog";
import { getPrivateResourceSettingsHref } from "@app/lib/launcherResourceAdminHref";
import { createApiClient } from "@app/lib/api";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { logQueries } from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    AI_GOVERNANCE_LOG_ACTIONS,
    AI_GOVERNANCE_LOG_NO_APP,
    type AiGovernanceLogAction,
    type AiGovernanceLogRow
} from "@server/routers/aiGovernance/types";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import axios from "axios";
import { ArrowUpRight, Key, Laptop, User } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

type Filters = {
    action?: string;
    appId?: string;
    actor?: string;
    resource?: string;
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
        appId: searchParams.get("appId") || undefined,
        actor: searchParams.get("actor") || undefined,
        resource: searchParams.get("resource") || undefined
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
            action: filters.action,
            actor: filters.actor,
            resource: filters.resource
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
    const filterAttributes = data?.filterAttributes ?? {
        actors: [],
        resources: []
    };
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
                                value: AI_GOVERNANCE_LOG_NO_APP,
                                label: t("aiGovernanceFilterNone")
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
            cell: ({ row }) =>
                row.original.appId ? (
                    <span className="whitespace-nowrap">
                        {getAiApp(row.original.appId)?.name ??
                            row.original.appId}
                    </span>
                ) : (
                    <span className="text-xs text-muted-foreground">-</span>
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
            accessorKey: "resourceName",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.resources}
                        label={t("resource")}
                        selectedValue={filters.resource}
                        onValueChange={(value) =>
                            handleFilterChange("resource", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => {
                const { resourceName, resourceNiceId, resourceType } =
                    row.original;
                if (!resourceName || !resourceNiceId) {
                    return (
                        <span className="text-xs text-muted-foreground">-</span>
                    );
                }
                return (
                    <Link
                        href={
                            resourceType === "private"
                                ? getPrivateResourceSettingsHref(
                                      orgId as string,
                                      resourceNiceId
                                  )
                                : `/${orgId}/settings/resources/public/${resourceNiceId}`
                        }
                    >
                        <Button variant="outline" size="sm">
                            {resourceName}
                            <ArrowUpRight className="ml-2 h-3 w-3" />
                        </Button>
                    </Link>
                );
            }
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
            accessorKey: "actor",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.actors.map((actor) => ({
                            value: actor.value,
                            label: actor.label
                        }))}
                        label={t("actor")}
                        selectedValue={filters.actor}
                        onValueChange={(value) =>
                            handleFilterChange("actor", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => {
                const {
                    actor,
                    actorType,
                    userDisplayName,
                    userEmail,
                    userName,
                    userId
                } = row.original;
                if (!actor) {
                    return (
                        <span className="text-xs text-muted-foreground">-</span>
                    );
                }
                const ActorIcon =
                    actorType === "user"
                        ? User
                        : actorType === "client"
                          ? Laptop
                          : Key;
                // The user a manual key is associated with
                const keyUser =
                    actorType === "virtualApiKey"
                        ? userDisplayName || userEmail || userName || userId
                        : null;
                // users show by display name, as on the other log pages
                const label =
                    actorType === "user" ? userDisplayName || actor : actor;
                return (
                    <div className="flex flex-col whitespace-nowrap">
                        <span className="flex items-center gap-1">
                            <ActorIcon className="h-4 w-4" />
                            {label}
                        </span>
                        {keyUser && (
                            <span className="text-xs text-muted-foreground">
                                {keyUser}
                            </span>
                        )}
                    </div>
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

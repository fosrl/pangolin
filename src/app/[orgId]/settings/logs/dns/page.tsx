"use client";

import { ColumnFilterButton } from "@app/components/ColumnFilterButton";
import { DateTimeValue } from "@app/components/DateTimePicker";
import { LogDataTable } from "@app/components/LogDataTable";
import LogRetentionWarning from "@app/components/LogRetentionWarning";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { Timestamp } from "@app/components/Timestamp";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { useStoredPageSize } from "@app/hooks/useStoredPageSize";
import { toast } from "@app/hooks/useToast";
import { createApiClient } from "@app/lib/api";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { dnsListLabel } from "@app/lib/dnsListLabel";
import { Badge } from "@app/components/ui/badge";
import { logQueries } from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    DnsQueryAction,
    DnsQueryLogRow
} from "@server/routers/dnsBlocking/types";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import axios from "axios";
import { ArrowUpRight, Laptop, User } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

type Filters = {
    action?: string;
    domain?: string;
    clientId?: string;
    userId?: string;
    list?: string;
};

function parseAction(value?: string): DnsQueryAction | undefined {
    return value === "allowed" || value === "blocked" ? value : undefined;
}

export default function DnsLogsPage() {
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const t = useTranslations();
    const { orgId } = useParams();
    const searchParams = useSearchParams();
    const { org } = useOrgContext();
    const { isPaidUser } = usePaidStatus();
    const enabled = isPaidUser(tierMatrix.dnsBlocking);

    const [isExporting, startTransition] = useTransition();

    const [filters, setFilters] = useState<Filters>({
        action: searchParams.get("action") || undefined,
        domain: searchParams.get("domain") || undefined,
        clientId: searchParams.get("clientId") || undefined,
        userId: searchParams.get("userId") || undefined,
        list: searchParams.get("list") || undefined
    });

    const [currentPage, setCurrentPage] = useState(0);
    const [pageSize, setPageSize] = useStoredPageSize("dns-query-logs", 20);

    const [dateRange, setDateRange] = useState<{
        startDate: DateTimeValue;
        endDate: DateTimeValue;
    }>(() => {
        const start = searchParams.get("start");
        const end = searchParams.get("end");
        if (start && end) {
            return {
                startDate: { date: new Date(start) },
                endDate: { date: new Date(end) }
            };
        }
        return {
            startDate: { date: getSevenDaysAgo() },
            endDate: { date: new Date() }
        };
    });

    const timeRange = useMemo(() => {
        let timeStart: string | undefined;
        let timeEnd: string | undefined;

        if (dateRange.startDate?.date) {
            const dt = new Date(dateRange.startDate.date);
            if (dateRange.startDate.time) {
                const [h, m, s] = dateRange.startDate.time
                    .split(":")
                    .map(Number);
                dt.setHours(h, m, s || 0);
            }
            timeStart = dt.toISOString();
        }

        if (dateRange.endDate?.date) {
            const dt = new Date(dateRange.endDate.date);
            if (dateRange.endDate.time) {
                const [h, m, s] = dateRange.endDate.time.split(":").map(Number);
                dt.setHours(h, m, s || 0);
            } else {
                const now = new Date();
                dt.setHours(
                    now.getHours(),
                    now.getMinutes(),
                    now.getSeconds(),
                    now.getMilliseconds()
                );
            }
            timeEnd = dt.toISOString();
        }

        return { timeStart, timeEnd };
    }, [dateRange]);

    const queryFilters = useMemo(
        () => ({
            ...timeRange,
            page: currentPage,
            pageSize,
            userId: filters.userId,
            domain: filters.domain,
            clientId: filters.clientId ? Number(filters.clientId) : undefined,
            list: filters.list,
            action: parseAction(filters.action)
        }),
        [timeRange, currentPage, pageSize, filters]
    );

    const { data, isFetching, isLoading, refetch } = useQuery({
        ...logQueries.dns({
            orgId: orgId as string,
            filters: queryFilters
        }),
        enabled
    });

    const rows = data?.log ?? [];
    const totalCount = data?.pagination?.total ?? 0;
    const filterAttributes = data?.filterAttributes ?? {
        domains: [],
        users: [],
        clients: [],
        lists: []
    };

    const updateUrlParams = (values: Record<string, string | undefined>) => {
        const params = new URLSearchParams(searchParams);
        for (const [key, value] of Object.entries(values)) {
            if (value) {
                params.set(key, value);
            } else {
                params.delete(key);
            }
        }
        router.replace(`?${params.toString()}`, { scroll: false });
    };

    const handleDateRangeChange = (
        startDate: DateTimeValue,
        endDate: DateTimeValue
    ) => {
        setDateRange({ startDate, endDate });
        setCurrentPage(0);
        updateUrlParams({
            start: startDate.date?.toISOString(),
            end: endDate.date?.toISOString()
        });
    };

    const handleFilterChange = (
        filterType: keyof Filters,
        value: string | undefined
    ) => {
        const newFilters = { ...filters, [filterType]: value };
        setFilters(newFilters);
        setCurrentPage(0);
        updateUrlParams(newFilters);
    };

    const handleRefresh = () => {
        // An end date without a time means "up to now"; move it forward so
        // refreshing picks up queries reported since the page loaded.
        if (dateRange.endDate?.date && !dateRange.endDate.time) {
            setDateRange((prev) => ({
                ...prev,
                endDate: { date: new Date() }
            }));
        } else {
            refetch();
        }
    };

    const exportData = async () => {
        try {
            const { page, pageSize, ...params } = queryFilters;
            const response = await api.get(`/org/${orgId}/logs/dns/export`, {
                responseType: "blob",
                params
            });

            const url = window.URL.createObjectURL(new Blob([response.data]));
            const link = document.createElement("a");
            link.href = url;
            const epoch = Math.floor(Date.now() / 1000);
            link.setAttribute(
                "download",
                `dns-query-logs-${orgId}-${epoch}.csv`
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

    const columns: ColumnDef<DnsQueryLogRow>[] = [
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
            accessorKey: "action",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={[
                            { value: "allowed", label: t("dnsLogsAllowed") },
                            { value: "blocked", label: t("dnsLogsBlocked") }
                        ]}
                        label={t("dnsLogsAction")}
                        selectedValue={filters.action}
                        onValueChange={(value) =>
                            handleFilterChange("action", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => (
                <span className="flex items-center gap-1">
                    {row.original.action === "blocked"
                        ? t("dnsLogsBlocked")
                        : t("dnsLogsAllowed")}
                </span>
            )
        },
        {
            accessorKey: "domain",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.domains.map((domain) => ({
                            value: domain,
                            label: domain
                        }))}
                        label={t("dnsLogsDomain")}
                        selectedValue={filters.domain}
                        onValueChange={(value) =>
                            handleFilterChange(
                                "domain",
                                value?.trim().toLowerCase() || undefined
                            )
                        }
                        allowArbitraryValues
                        searchPlaceholder={t("dnsLogsSearchDomain")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => (
                <span className="whitespace-nowrap font-mono text-xs">
                    {row.original.domain}
                </span>
            )
        },
        {
            accessorKey: "lists",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.lists.map((l) => ({
                            value: l.key,
                            label: dnsListLabel(
                                t,
                                l.key,
                                filterAttributes.lists
                            )
                        }))}
                        label={t("dnsLogsLists")}
                        selectedValue={filters.list}
                        onValueChange={(value) =>
                            handleFilterChange("list", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) =>
                row.original.lists.length === 0 ? (
                    <span className="text-xs text-muted-foreground">-</span>
                ) : (
                    <div className="flex flex-wrap gap-1">
                        {row.original.lists.map((key) => (
                            <Badge key={key} variant="secondary">
                                {dnsListLabel(t, key, filterAttributes.lists)}
                            </Badge>
                        ))}
                    </div>
                )
        },
        {
            accessorKey: "clientName",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.clients.map((c) => ({
                            value: c.id.toString(),
                            label: c.name
                        }))}
                        label={t("dnsLogsClient")}
                        selectedValue={filters.clientId}
                        onValueChange={(value) =>
                            handleFilterChange("clientId", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => {
                const { clientName, clientNiceId, userId } = row.original;
                if (clientName && clientNiceId) {
                    const clientType = userId ? "user" : "machine";
                    return (
                        <Link
                            href={`/${row.original.orgId}/settings/clients/${clientType}/${clientNiceId}`}
                        >
                            <Button variant="outline" size="sm">
                                <Laptop className="mr-1 h-3 w-3" />
                                {clientName}
                                <ArrowUpRight className="ml-2 h-3 w-3" />
                            </Button>
                        </Link>
                    );
                }
                return <span className="text-xs text-muted-foreground">-</span>;
            }
        },
        {
            accessorKey: "userEmail",
            header: () => (
                <div className="flex items-center gap-2 px-2">
                    <ColumnFilterButton
                        options={filterAttributes.users.map((u) => ({
                            value: u.id,
                            label: u.email || u.id
                        }))}
                        label={t("dnsLogsUser")}
                        selectedValue={filters.userId}
                        onValueChange={(value) =>
                            handleFilterChange("userId", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                    />
                </div>
            ),
            cell: ({ row }) => {
                const { userEmail, userId } = row.original;
                if (userEmail || userId) {
                    return (
                        <span className="flex items-center gap-1 whitespace-nowrap">
                            <User className="h-4 w-4" />
                            {userEmail ?? userId}
                        </span>
                    );
                }
                return <span className="text-xs text-muted-foreground">-</span>;
            }
        },
        {
            accessorKey: "count",
            header: () => <span className="px-2">{t("dnsLogsCount")}</span>,
            cell: ({ row }) => (
                <span className="whitespace-nowrap">
                    {row.original.count.toLocaleString()}
                </span>
            )
        }
    ];

    return (
        <>
            <SettingsSectionTitle
                title={t("dnsLogsTitle")}
                description={t("dnsLogsDescription")}
            />

            <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />

            {org.org.settingsLogRetentionDaysDns === 0 && (
                <LogRetentionWarning
                    orgId={orgId as string}
                    logTypeLabel={t("dnsLogsTitle")}
                />
            )}

            <LogDataTable
                columns={columns}
                data={rows}
                title={t("dnsLogsTitle")}
                searchPlaceholder={t("dnsLogsSearchDomain")}
                searchColumn="domain"
                onRefresh={handleRefresh}
                isRefreshing={isFetching}
                onExport={() => startTransition(exportData)}
                isExporting={isExporting}
                onDateRangeChange={handleDateRangeChange}
                dateRange={{
                    start: dateRange.startDate,
                    end: dateRange.endDate
                }}
                defaultSort={{
                    id: "timestamp",
                    desc: true
                }}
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
                rowAllowed={(row) => row.action === "allowed"}
            />
        </>
    );
}

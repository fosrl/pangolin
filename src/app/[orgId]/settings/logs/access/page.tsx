"use client";
import { Timestamp } from "@app/components/Timestamp";
import { Button } from "@app/components/ui/button";
import { toast } from "@app/hooks/useToast";
import { useState, useTransition, useMemo } from "react";
import { createApiClient } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogDataTable } from "@app/components/LogDataTable";
import { ColumnDef } from "@tanstack/react-table";
import { DateTimeValue } from "@app/components/DateTimePicker";
import { ArrowUpRight, Key, User } from "lucide-react";
import Link from "next/link";
import { LogRowLinks } from "@app/components/LogRowLinks";
import { ColumnFilterButton } from "@app/components/ColumnFilterButton";
import { ColumnMultiFilterButton } from "@app/components/ColumnMultiFilterButton";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { build } from "@server/build";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import {
    getLogTimeRange,
    logDateRangeFromUrlParams,
    logDateRangeToUrlParams
} from "@app/lib/logTimeRange";
import { getPrivateResourceSettingsHref } from "@app/lib/launcherResourceAdminHref";
import axios from "axios";
import { useStoredPageSize } from "@app/hooks/useStoredPageSize";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import LogRetentionWarning from "@app/components/LogRetentionWarning";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { logQueries } from "@app/lib/queries";
import { useQuery } from "@tanstack/react-query";
import { countryCodeToFlagEmoji } from "@app/lib/countryCodeToFlagEmoji";

export default function GeneralPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const api = createApiClient(useEnvContext());
    const t = useTranslations();
    const { orgId } = useParams();

    const { org } = useOrgContext();
    const { isPaidUser } = usePaidStatus();

    const [isExporting, startTransition] = useTransition();

    const [filters, setFilters] = useState<{
        action?: string;
        type?: string;
        resourceId?: string;
        location?: string;
        actorId?: string;
        ip?: string[];
    }>({
        action: searchParams.get("action") || undefined,
        type: searchParams.get("type") || undefined,
        resourceId: searchParams.get("resourceId") || undefined,
        location: searchParams.get("location") || undefined,
        actorId: searchParams.get("actorId") || undefined,
        ip: searchParams.getAll("ip") || undefined
    });

    const [currentPage, setCurrentPage] = useState<number>(0);
    const [pageSize, setPageSize] = useStoredPageSize("access-audit-logs", 20);

    const getDefaultDateRange = () => {
        const fromUrl = logDateRangeFromUrlParams(searchParams);
        if (fromUrl) {
            return fromUrl;
        }
        return {
            startDate: { date: getSevenDaysAgo() },
            endDate: { date: new Date() }
        };
    };

    const [dateRange, setDateRange] = useState<{
        startDate: DateTimeValue;
        endDate: DateTimeValue;
    }>(getDefaultDateRange());

    const queryFilters = useMemo(() => {
        const { timeStart, timeEnd } = getLogTimeRange(dateRange);

        return {
            timeStart,
            timeEnd,
            page: currentPage,
            pageSize,
            ...filters,
            resourceId: filters.resourceId
                ? Number(filters.resourceId)
                : undefined
        };
    }, [dateRange, currentPage, pageSize, filters]);

    const { data, isFetching, isLoading, refetch } = useQuery({
        ...logQueries.access({
            orgId: orgId as string,
            filters: queryFilters
        }),
        enabled: isPaidUser(tierMatrix.accessLogs) && build !== "oss"
    });

    const rows = data?.log ?? [];
    const totalCount = data?.pagination?.total ?? 0;
    const filterAttributes = data?.filterAttributes ?? {
        actorOptions: [],
        resources: [],
        locations: []
    };

    const handleDateRangeChange = (
        startDate: DateTimeValue,
        endDate: DateTimeValue
    ) => {
        setDateRange({ startDate, endDate });
        setCurrentPage(0);
        updateUrlParamsForAllFilters(
            logDateRangeToUrlParams(startDate, endDate)
        );
    };

    const handlePageChange = (newPage: number) => {
        setCurrentPage(newPage);
    };

    const handleRefresh = () => {
        // When the end date has no explicit time, it represents an
        // open-ended "up to now" upper bound. Since dateRange is only
        // recomputed on user interaction, that upper bound otherwise stays
        // frozen at whenever the page first loaded, so refreshing would
        // never surface logs created since then. Bump it to the current
        // time so the query key changes and refetches the latest window.
        if (dateRange.endDate?.date && !dateRange.endDate.time) {
            setDateRange((prev) => ({
                ...prev,
                endDate: { date: new Date() }
            }));
        } else {
            refetch();
        }
    };

    const handlePageSizeChange = (newPageSize: number) => {
        setPageSize(newPageSize);
        setCurrentPage(0);
    };

    const handleFilterChange = (
        filterType: keyof typeof filters,
        value: string | string[] | undefined
    ) => {
        const newFilters = { ...filters, [filterType]: value };
        setFilters(newFilters);
        setCurrentPage(0);
        updateUrlParamsForAllFilters(newFilters);
    };

    const updateUrlParamsForAllFilters = (
        newFilters:
            | typeof filters
            | {
                  start: string;
                  end: string;
                  startTime: string;
                  endTime: string;
              }
    ) => {
        const params = new URLSearchParams(searchParams);
        Object.entries(newFilters).forEach(([key, value]) => {
            params.delete(key);
            if (typeof value === "string") {
                params.set(key, value);
            } else if (typeof value !== "undefined" && "length" in value) {
                for (const element of value) {
                    params.append(key, element);
                }
            }
        });
        router.replace(`?${params.toString()}`, { scroll: false });
    };

    const exportData = async () => {
        try {
            const { ip, ...restFilters } = filters;
            const params: any = {
                ...getLogTimeRange(dateRange),
                ...restFilters
            };

            // axios serializes arrays as `ip[]=…`, which express's query
            // parser does not read back as `ip`, so pass them in the URL
            const sp = new URLSearchParams((ip ?? []).map((ip) => ["ip", ip]));

            const response = await api.get(
                `/org/${orgId}/logs/access/export?${sp.toString()}`,
                {
                    responseType: "blob",
                    params
                }
            );

            const url = window.URL.createObjectURL(new Blob([response.data]));
            const link = document.createElement("a");
            link.href = url;
            const epoch = Math.floor(Date.now() / 1000);
            link.setAttribute(
                "download",
                `access-audit-logs-${orgId}-${epoch}.csv`
            );
            document.body.appendChild(link);
            link.click();
            link.parentNode?.removeChild(link);
        } catch (error) {
            let apiErrorMessage: string | null = null;
            if (axios.isAxiosError(error) && error.response) {
                const data = error.response.data;

                if (data instanceof Blob && data.type === "application/json") {
                    const text = await data.text();
                    const errorData = JSON.parse(text);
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

    const columns: ColumnDef<any>[] = [
        {
            accessorKey: "timestamp",
            header: () => {
                return <span className="px-2">{t("timestamp")}</span>;
            },
            cell: ({ row }) => {
                return (
                    <div className="whitespace-nowrap">
                        <Timestamp
                            value={row.original.timestamp}
                            unit="s"
                            display="absolute"
                        />
                    </div>
                );
            }
        },
        {
            accessorKey: "action",
            header: () => {
                return (
                    <div className="flex items-center gap-2 px-2">
                        <ColumnFilterButton
                            options={[
                                { value: "true", label: "Allowed" },
                                { value: "false", label: "Denied" }
                            ]}
                            label={t("action")}
                            selectedValue={filters.action}
                            onValueChange={(value) =>
                                handleFilterChange("action", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                        />
                    </div>
                );
            },
            cell: ({ row }) => {
                return (
                    <span className="flex items-center gap-1">
                        {row.original.action ? <>Allowed</> : <>Denied</>}
                    </span>
                );
            }
        },
        {
            accessorKey: "ip",
            header: () => (
                <span className="px-2">
                    <ColumnMultiFilterButton
                        options={(filters.ip ?? []).map((ip) => ({
                            label: ip,
                            value: ip
                        }))}
                        label={t("ip")}
                        allowArbitraryValues
                        searchPlaceholder={t("ipFilterSearchPlaceholder")}
                        emptyMessage={t("ipFilterEmptyMessage")}
                        selectedValues={filters.ip ?? []}
                        onSelectedValuesChange={(value) =>
                            handleFilterChange("ip", value)
                        }
                    />
                </span>
            ),
            cell: ({ row }) => {
                return row.original.ip ? (
                    row.original.ip
                ) : (
                    <span className="text-xs text-muted-foreground">-</span>
                );
            }
        },
        {
            accessorKey: "location",
            header: () => {
                return (
                    <div className="flex items-center gap-2 px-2">
                        <ColumnFilterButton
                            options={filterAttributes.locations.map(
                                (location) => ({
                                    value: location,
                                    label: `${location} ${countryCodeToFlagEmoji(location)}`
                                })
                            )}
                            label={t("location")}
                            selectedValue={filters.location}
                            onValueChange={(value) =>
                                handleFilterChange("location", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                        />
                    </div>
                );
            },
            cell: ({ row }) => {
                return (
                    <span className="flex items-center gap-1">
                        {row.original.location ? (
                            <span className="text-muted-foreground text-xs">
                                {row.original.location}{" "}
                                {countryCodeToFlagEmoji(row.original.location)}
                            </span>
                        ) : (
                            <span className="text-muted-foreground text-xs">
                                -
                            </span>
                        )}
                    </span>
                );
            }
        },
        {
            accessorKey: "resourceName",
            header: () => {
                return (
                    <div className="flex items-center gap-2 px-2">
                        <ColumnFilterButton
                            options={filterAttributes.resources.map((res) => ({
                                value: res.id.toString(),
                                label: res.name || "Unnamed Resource"
                            }))}
                            label={t("resource")}
                            selectedValue={filters.resourceId}
                            onValueChange={(value) =>
                                handleFilterChange("resourceId", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                        />
                    </div>
                );
            },
            cell: ({ row }) => {
                if (
                    !row.original.resourceNiceId ||
                    !row.original.resourceName
                ) {
                    return (
                        <span className="text-xs text-muted-foreground">-</span>
                    );
                }
                return (
                    <Link
                        href={
                            row.original.siteResourceId != null
                                ? getPrivateResourceSettingsHref(
                                      row.original.orgId,
                                      row.original.resourceNiceId
                                  )
                                : `/${row.original.orgId}/settings/resources/public/${row.original.resourceNiceId}`
                        }
                    >
                        <Button variant="outline" size="sm">
                            {row.original.resourceName}
                            <ArrowUpRight className="ml-2 h-3 w-3" />
                        </Button>
                    </Link>
                );
            }
        },
        {
            accessorKey: "type",
            header: () => {
                return (
                    <div className="flex items-center gap-2 px-2">
                        <ColumnFilterButton
                            options={[
                                { value: "password", label: "Password" },
                                { value: "pincode", label: "Pincode" },
                                { value: "login", label: "Login" },
                                {
                                    value: "whitelistedEmail",
                                    label: "Whitelisted Email"
                                },
                                { value: "ssh", label: "SSH" },
                                { value: "rdp", label: "RDP" },
                                { value: "vnc", label: "VNC" }
                            ]}
                            label={t("type")}
                            selectedValue={filters.type}
                            onValueChange={(value) =>
                                handleFilterChange("type", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                        />
                    </div>
                );
            },
            cell: ({ row }) => {
                const typeLabel = row.original.type
                    ? row.original.type === "ssh" ||
                      row.original.type === "rdp" ||
                      row.original.type === "vnc"
                        ? row.original.type.toUpperCase()
                        : row.original.type.charAt(0).toUpperCase() +
                          row.original.type.slice(1)
                    : null;
                return typeLabel ? (
                    <span>{typeLabel}</span>
                ) : (
                    <span className="text-xs text-muted-foreground">-</span>
                );
            }
        },
        {
            accessorKey: "actorDisplayName",
            header: () => {
                return (
                    <div className="flex items-center gap-2 px-2">
                        <ColumnFilterButton
                            options={filterAttributes.actorOptions.map(
                                (actor) => ({
                                    value: actor.id,
                                    label: actor.name
                                })
                            )}
                            label={t("actor")}
                            selectedValue={filters.actorId}
                            onValueChange={(value) =>
                                handleFilterChange("actorId", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                        />
                    </div>
                );
            },
            cell: ({ row }) => {
                return (
                    <span className="flex items-center gap-1">
                        {row.original.actorDisplayName ? (
                            <>
                                {row.original.actorType == "user" ? (
                                    <User className="h-4 w-4" />
                                ) : (
                                    <Key className="h-4 w-4" />
                                )}
                                {row.original.actorDisplayName}
                            </>
                        ) : (
                            <span className="text-xs text-muted-foreground">
                                -
                            </span>
                        )}
                    </span>
                );
            }
        },
        {
            accessorKey: "actorId",
            header: () => <span className="px-2">{t("actorId")}</span>,
            cell: ({ row }) => (
                <span className="flex items-center gap-1">
                    {row.original.actorId || (
                        <span className="text-xs text-muted-foreground">-</span>
                    )}
                </span>
            )
        }
    ];

    const renderExpandedRow = (row: any) => {
        return (
            <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    {row.userAgent != "node" && (
                        <div>
                            <strong>User Agent:</strong>
                            <p className="text-muted-foreground mt-1 break-all">
                                {row.userAgent || "N/A"}
                            </p>
                        </div>
                    )}
                    <LogRowLinks
                        orgId={orgId as string}
                        actorType={row.actorType}
                        actorId={row.actorId}
                        metadata={row.metadata}
                    />
                    {row.actorType === "user" && row.actor && (
                        <div>
                            <strong>{t("username")}:</strong>
                            <p className="text-muted-foreground mt-1 break-all">
                                {row.actor}
                            </p>
                        </div>
                    )}
                    <div>
                        <strong>Metadata:</strong>
                        <pre className="text-muted-foreground mt-1 text-xs bg-background p-2 rounded border overflow-auto">
                            {row.metadata
                                ? JSON.stringify(
                                      JSON.parse(row.metadata),
                                      null,
                                      2
                                  )
                                : "N/A"}
                        </pre>
                    </div>
                </div>
            </div>
        );
    };

    return (
        <>
            <SettingsSectionTitle
                title={t("accessLogs")}
                description={t("accessLogsDescription")}
            />

            <PaidFeaturesAlert tiers={tierMatrix.accessLogs} />

            {org.org.settingsLogRetentionDaysAccess === 0 && (
                <LogRetentionWarning
                    orgId={orgId as string}
                    logTypeLabel={t("accessLogs")}
                />
            )}

            <LogDataTable
                columns={columns}
                data={rows}
                title={t("accessLogs")}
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
                onPageChange={handlePageChange}
                onPageSizeChange={handlePageSizeChange}
                isLoading={isLoading}
                expandable={true}
                renderExpandedRow={renderExpandedRow}
                disabled={!isPaidUser(tierMatrix.accessLogs) || build === "oss"}
            />
        </>
    );
}

"use client";

import { cn } from "@app/lib/cn";
import { getSevenDaysAgo } from "@app/lib/getSevenDaysAgo";
import { dnsListLabel } from "@app/lib/dnsListLabel";
import {
    dnsAnalyticsFiltersSchema,
    dnsAnalyticsQueries,
    type DnsAnalyticsFilters
} from "@app/lib/queries";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useQuery } from "@tanstack/react-query";
import { LoaderIcon, RefreshCw, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterSelect } from "./AiUsageAnalyticsData";
import { DateRangePicker, type DateTimeValue } from "./DateTimePicker";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "./InfoSection";
import { ToggleableTrendChart } from "./ai-usage-analytics/ToggleableTrendChart";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader } from "./ui/card";
import { Separator } from "./ui/separator";
import LogRetentionWarning from "./LogRetentionWarning";
import { PaidFeaturesAlert } from "./PaidFeaturesAlert";

export type DnsAnalyticsDataProps = {
    orgId: string;
};

const numberFormatter = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 1,
    notation: "compact",
    compactDisplay: "short"
});

function formatCount(value: number | undefined) {
    return value === undefined ? "--" : numberFormatter.format(value);
}

export function DnsAnalyticsData(props: DnsAnalyticsDataProps) {
    const t = useTranslations();
    const searchParams = useSearchParams();
    const path = usePathname();
    const router = useRouter();
    const { isPaidUser } = usePaidStatus();
    const { org } = useOrgContext();

    const filters = dnsAnalyticsFiltersSchema.parse(
        Object.fromEntries(searchParams.entries())
    );
    const isEmptySearchParams = Object.values(filters).every(
        (v) => v === undefined
    );

    const dateRange = {
        startDate: filters.timeStart
            ? new Date(filters.timeStart)
            : getSevenDaysAgo(),
        endDate: filters.timeEnd ? new Date(filters.timeEnd) : new Date()
    };

    const { data, isLoading, isFetching, refetch } = useQuery({
        ...dnsAnalyticsQueries.overview({ orgId: props.orgId, filters }),
        enabled: isPaidUser(tierMatrix.dnsBlocking)
    });

    function setFilter(key: keyof DnsAnalyticsFilters, value?: string) {
        const newSearch = new URLSearchParams(searchParams);
        newSearch.delete(key);
        if (value !== undefined) {
            newSearch.set(key, value);
        }
        router.replace(`${path}?${newSearch.toString()}`);
    }

    function handleTimeRangeUpdate(start: DateTimeValue, end: DateTimeValue) {
        const newSearch = new URLSearchParams(searchParams);
        const apply = (key: string, value: DateTimeValue) => {
            if (!value.date) return;
            const date = new Date(value.date);
            if (value.time) {
                const [h, m, s] = value.time.split(":").map(Number);
                date.setHours(h || 0, m || 0, s || 0);
            }
            newSearch.set(key, date.toISOString());
        };
        apply("timeStart", start);
        apply("timeEnd", end);
        router.replace(`${path}?${newSearch.toString()}`);
    }

    function getDateTime(date: Date) {
        return `${date.getHours()}:${date.getMinutes()}`;
    }

    const userOptions = (data?.filterAttributes.users ?? []).map((u) => ({
        value: u.id,
        label: u.displayName ?? u.id
    }));
    const clientOptions = (data?.filterAttributes.clients ?? []).map((c) => ({
        value: String(c.id),
        label: c.name
    }));
    const lists = data?.filterAttributes.lists ?? [];
    const listOptions = lists.map((l) => ({
        value: l.key,
        label: dnsListLabel(t, l.key, lists)
    }));

    const blockedPercent =
        data && data.totalQueries > 0
            ? Math.round((data.blockedQueries / data.totalQueries) * 1000) / 10
            : undefined;

    const series = [
        {
            key: "allowed",
            label: t("dnsLogsAllowed"),
            color: "var(--chart-2)"
        },
        {
            key: "blocked",
            label: t("dnsLogsBlocked"),
            color: "var(--chart-5)"
        }
    ];

    return (
        <>
            <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />

            {org.org.settingsLogRetentionDaysDns === 0 && (
                <LogRetentionWarning
                    orgId={props.orgId}
                    logTypeLabel={t("dnsLogsTitle")}
                />
            )}

            <div className="flex flex-col gap-5">
                <Card>
                    <CardHeader className="flex flex-row flex-wrap items-end gap-x-3 gap-y-3 space-y-0">
                        <DateRangePicker
                            startValue={{
                                date: dateRange.startDate,
                                time: getDateTime(dateRange.startDate)
                            }}
                            endValue={{
                                date: dateRange.endDate,
                                time: getDateTime(dateRange.endDate)
                            }}
                            onRangeChange={handleTimeRangeUpdate}
                            className="flex-wrap gap-2"
                        />

                        <Separator className="w-px h-6 self-end relative bottom-1.5 hidden lg:block" />

                        <FilterSelect
                            id="userId"
                            label={t("dnsLogsUser")}
                            value={filters.userId}
                            options={userOptions}
                            placeholder={t("dnsAnalyticsAllUsers")}
                            onValueChange={(v) => setFilter("userId", v)}
                        />
                        <FilterSelect
                            id="clientId"
                            label={t("dnsLogsClient")}
                            value={filters.clientId?.toString()}
                            options={clientOptions}
                            placeholder={t("dnsAnalyticsAllClients")}
                            onValueChange={(v) => setFilter("clientId", v)}
                        />
                        <FilterSelect
                            id="list"
                            label={t("dnsAnalyticsList")}
                            value={filters.list}
                            options={listOptions}
                            placeholder={t("dnsAnalyticsAllLists")}
                            onValueChange={(v) => setFilter("list", v)}
                        />

                        <div className="flex items-center gap-2 ml-auto">
                            {!isEmptySearchParams && (
                                <Button
                                    variant="ghost"
                                    onClick={() => router.replace(path)}
                                    className="gap-2"
                                >
                                    <XIcon className="size-4" />
                                    {t("aiUsageResetFilters")}
                                </Button>
                            )}
                            <Button
                                variant="outline"
                                onClick={() => refetch()}
                                disabled={isFetching}
                                className="gap-2"
                            >
                                <RefreshCw
                                    className={cn(
                                        "size-4",
                                        isFetching && "animate-spin"
                                    )}
                                />
                                {t("aiUsageRefresh")}
                            </Button>
                        </div>
                    </CardHeader>
                </Card>

                <Card>
                    <CardHeader>
                        <InfoSections cols={4}>
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("dnsAnalyticsTotalQueries")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    {formatCount(data?.totalQueries)}
                                </InfoSectionContent>
                            </InfoSection>
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("dnsAnalyticsBlockedQueries")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    {formatCount(data?.blockedQueries)}
                                    {blockedPercent !== undefined && (
                                        <span className="ml-2 text-muted-foreground">
                                            ({blockedPercent}%)
                                        </span>
                                    )}
                                </InfoSectionContent>
                            </InfoSection>
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("dnsAnalyticsUniqueDomains")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    {formatCount(data?.uniqueDomains)}
                                </InfoSectionContent>
                            </InfoSection>
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("dnsAnalyticsClients")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    {formatCount(data?.activeClients)}
                                </InfoSectionContent>
                            </InfoSection>
                        </InfoSections>
                    </CardHeader>
                </Card>

                <Card>
                    <CardContent className="p-6">
                        <ToggleableTrendChart
                            title={t("dnsAnalyticsQueriesPerDay")}
                            data={data?.timeSeries ?? []}
                            series={series}
                            isLoading={isLoading}
                        />
                    </CardContent>
                </Card>

                <div className="grid lg:grid-cols-2 gap-5">
                    <RankCard
                        title={t("dnsAnalyticsTopBlockedDomains")}
                        nameLabel={t("dnsLogsDomain")}
                        countLabel={t("dnsLogsBlocked")}
                        emptyText={t("dnsAnalyticsNoData")}
                        isLoading={isLoading}
                        items={(data?.topBlockedDomains ?? []).map((d) => ({
                            key: d.domain,
                            label: d.domain,
                            count: d.count
                        }))}
                        mono
                    />
                    <RankCard
                        title={t("dnsAnalyticsTopAllowedDomains")}
                        nameLabel={t("dnsLogsDomain")}
                        countLabel={t("dnsLogsAllowed")}
                        emptyText={t("dnsAnalyticsNoData")}
                        isLoading={isLoading}
                        items={(data?.topAllowedDomains ?? []).map((d) => ({
                            key: d.domain,
                            label: d.domain,
                            count: d.count
                        }))}
                        mono
                    />
                </div>

                <div className="grid lg:grid-cols-2 gap-5">
                    <RankCard
                        title={t("dnsAnalyticsTopLists")}
                        nameLabel={t("dnsAnalyticsList")}
                        countLabel={t("dnsAnalyticsQueries")}
                        secondaryLabel={t("dnsLogsBlocked")}
                        emptyText={t("dnsAnalyticsNoData")}
                        isLoading={isLoading}
                        items={(data?.topLists ?? []).map((l) => ({
                            key: l.key,
                            label: dnsListLabel(t, l.key, lists),
                            count: l.total,
                            secondary: l.blocked
                        }))}
                    />
                    <RankCard
                        title={t("dnsAnalyticsTopUsers")}
                        nameLabel={t("dnsLogsUser")}
                        countLabel={t("dnsAnalyticsQueries")}
                        secondaryLabel={t("dnsLogsBlocked")}
                        emptyText={t("dnsAnalyticsNoData")}
                        isLoading={isLoading}
                        items={(data?.topUsers ?? []).map((u) => ({
                            key: u.userId,
                            label: u.displayName ?? u.userId,
                            count: u.total,
                            secondary: u.blocked
                        }))}
                    />
                </div>
            </div>
        </>
    );
}

type RankItem = {
    key: string;
    label: string;
    count: number;
    secondary?: number;
};

function RankCard(props: {
    title: string;
    nameLabel: string;
    countLabel: string;
    secondaryLabel?: string;
    emptyText: string;
    isLoading: boolean;
    items: RankItem[];
    mono?: boolean;
}) {
    const max = Math.max(1, ...props.items.map((i) => i.count));
    const hasSecondary = props.secondaryLabel !== undefined;

    return (
        <Card className="w-full h-full">
            <CardHeader>
                <h3 className="font-semibold">{props.title}</h3>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
                <div className="flex items-center gap-4 px-2 text-sm font-semibold text-muted-foreground">
                    <span className="flex-1">{props.nameLabel}</span>
                    {hasSecondary && (
                        <span className="w-20 text-end">
                            {props.secondaryLabel}
                        </span>
                    )}
                    <span className="w-20 text-end">{props.countLabel}</span>
                </div>
                {props.items.length === 0 ? (
                    <div className="flex items-center justify-center py-6 text-sm text-muted-foreground">
                        {props.isLoading ? (
                            <LoaderIcon className="size-4 animate-spin" />
                        ) : (
                            props.emptyText
                        )}
                    </div>
                ) : (
                    <ol className="flex flex-col gap-1">
                        {props.items.map((item) => (
                            <li
                                key={item.key}
                                className="relative flex items-center gap-4 rounded-xs px-2 py-1 text-sm hover:bg-muted"
                            >
                                <div
                                    className="absolute inset-y-0 left-0 rounded-xs bg-primary/10"
                                    style={{
                                        width: `${(item.count / max) * 100}%`
                                    }}
                                />
                                <span
                                    className={cn(
                                        "relative flex-1 truncate",
                                        props.mono && "font-mono"
                                    )}
                                    title={item.label}
                                >
                                    {item.label}
                                </span>
                                {hasSecondary && (
                                    <span className="relative w-20 text-end text-muted-foreground">
                                        {(item.secondary ?? 0).toLocaleString()}
                                    </span>
                                )}
                                <span className="relative w-20 text-end">
                                    {item.count.toLocaleString()}
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
            </CardContent>
        </Card>
    );
}

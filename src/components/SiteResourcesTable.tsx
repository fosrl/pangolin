"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import {
    ControlledDataTable,
    type ExtendedColumnDef
} from "@app/components/ui/controlled-data-table";
import { InfoPopup } from "@app/components/ui/info-popup";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { createApiClient } from "@app/lib/api";
import { formatSiteResourceDestinationDisplay } from "@app/lib/formatSiteResourceAccess";
import { getPrivateResourceSettingsHref } from "@app/lib/launcherResourceAdminHref";
import type { ListResourcesResponse } from "@server/routers/resource";
import type { ListAllSiteResourcesByOrgResponse } from "@server/routers/siteResource";
import type ResponseT from "@server/types/Response";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { PaginationState } from "@tanstack/react-table";
import { isAxiosError } from "axios";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useParams } from "next/navigation";
import { toUnicode } from "punycode";
import { useMemo, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

// Keep in step with the first page fetched in sites/[niceId]/resources/page.tsx.
const SITE_RESOURCES_PAGE_SIZE = 20;

type ResourceKind = "public" | "private";

type PublicResourceRow = ListResourcesResponse["resources"][number];
type PrivateResourceRow =
    ListAllSiteResourcesByOrgResponse["siteResources"][number];

type Row = {
    id: number;
    name: string;
    type: string;
    access: React.ReactNode;
    editHref: string;
};

function isForbidden(e: unknown): boolean {
    return isAxiosError(e) && e.response?.status === 403;
}

function isSafeUrlForLink(href: string): boolean {
    try {
        void new URL(href);
        return true;
    } catch {
        return false;
    }
}

function publicTypeLabel(r: PublicResourceRow): string {
    if (r.mode === "http") {
        return r.ssl ? "HTTPS" : "HTTP";
    }
    return (r.mode || "-").toUpperCase();
}

function PublicAccess({ resource: r }: { resource: PublicResourceRow }) {
    const t = useTranslations();
    if (!["http", "ssh", "rdp", "vnc", "inference"].includes(r.mode || "")) {
        return (
            <CopyToClipboard
                text={r.proxyPort?.toString() ?? ""}
                isLink={false}
            />
        );
    }
    if (!r.domainId) {
        return (
            <InfoPopup
                info={t("domainNotFoundDescription")}
                text={t("domainNotFound")}
            />
        );
    }
    const url = `${r.ssl ? "https" : "http"}://${toUnicode(r.fullDomain || "")}`;
    return (
        <CopyToClipboard
            text={url}
            isLink={isSafeUrlForLink(url)}
            displayText={url}
        />
    );
}

function PrivateAccess({ row }: { row: PrivateResourceRow }) {
    if (row.mode === "http" && row.fullDomain) {
        const url = `${row.ssl ? "https" : "http"}://${toUnicode(row.fullDomain)}`;
        return (
            <CopyToClipboard
                text={url}
                isLink={isSafeUrlForLink(url)}
                displayText={url}
            />
        );
    }
    const alias = row.alias?.trim();
    if (alias) {
        return <CopyToClipboard text={alias} isLink={false} />;
    }
    const dest = formatSiteResourceDestinationDisplay({
        mode: row.mode,
        destination: row.destination,
        destinationPort: row.destinationPort ?? null,
        scheme: row.scheme
    });
    return (
        <CopyToClipboard
            text={dest}
            isLink={isSafeUrlForLink(dest)}
            displayText={dest}
        />
    );
}

type SiteResourcesTableProps = {
    siteId: number;
    /** Pass when not under `/[orgId]/...` routes, e.g. in a dialog. */
    orgIdOverride?: string;
    /** First page of public resources, fetched on the server. */
    initialPublicData?: ListResourcesResponse | null;
    /** First page of private resources, fetched on the server. */
    initialPrivateData?: ListAllSiteResourcesByOrgResponse | null;
    initialPublicForbidden?: boolean;
    initialPrivateForbidden?: boolean;
};

export default function SiteResourcesTable({
    siteId,
    orgIdOverride,
    initialPublicData = null,
    initialPrivateData = null,
    initialPublicForbidden = false,
    initialPrivateForbidden = false
}: SiteResourcesTableProps) {
    const t = useTranslations();
    const params = useParams<{ orgId: string }>();
    const orgId = orgIdOverride ?? params.orgId;
    const { env } = useEnvContext();
    const api = useMemo(() => createApiClient({ env }), [env]);

    // null until the user picks one; until then the default is worked out
    // from what the site has.
    const [chosenKind, setChosenKind] = useState<ResourceKind | null>(null);
    const [query, setQuery] = useState("");
    const [pagination, setPagination] = useState<PaginationState>({
        pageIndex: 0,
        pageSize: SITE_RESOURCES_PAGE_SIZE
    });

    function listParams(pageIndex: number, pageSize: number, q: string) {
        const sp = new URLSearchParams({
            page: String(pageIndex + 1),
            pageSize: String(pageSize),
            siteId: String(siteId)
        });
        if (q) {
            sp.set("query", q);
        }
        return sp.toString();
    }

    const fetchPublic = async (params: string) => {
        const res = await api.get<ResponseT<ListResourcesResponse>>(
            `/org/${orgId}/resources?${params}`
        );
        return res.data.data!;
    };

    const fetchPrivate = async (params: string) => {
        const res = await api.get<ResponseT<ListAllSiteResourcesByOrgResponse>>(
            `/org/${orgId}/site-resources?${params}`
        );
        return res.data.data!;
    };

    // The unfiltered first page of each kind. The server-fetched data only
    // matches this view, and its totals decide which kind to show first.
    const initialParams = listParams(0, SITE_RESOURCES_PAGE_SIZE, "");
    const currentParams = listParams(
        pagination.pageIndex,
        pagination.pageSize,
        query
    );
    const isInitialView = currentParams === initialParams;

    const publicFirstPage = useQuery({
        queryKey: [
            "siteResourcesTable",
            "public",
            orgId,
            siteId,
            initialParams
        ],
        enabled: !initialPublicForbidden,
        initialData: initialPublicData ?? undefined,
        queryFn: () => fetchPublic(initialParams)
    });

    const privateFirstPage = useQuery({
        queryKey: [
            "siteResourcesTable",
            "private",
            orgId,
            siteId,
            initialParams
        ],
        enabled: !initialPrivateForbidden,
        initialData: initialPrivateData ?? undefined,
        queryFn: () => fetchPrivate(initialParams)
    });

    const publicForbidden =
        initialPublicForbidden ||
        (publicFirstPage.isError && isForbidden(publicFirstPage.error));
    const privateForbidden =
        initialPrivateForbidden ||
        (privateFirstPage.isError && isForbidden(privateFirstPage.error));

    // Show public resources unless the user can't list them, or the site has
    // none but does have private ones.
    const defaultKind: ResourceKind =
        publicForbidden && !privateForbidden
            ? "private"
            : publicFirstPage.data?.pagination.total === 0 &&
                (privateFirstPage.data?.pagination.total ?? 0) > 0
              ? "private"
              : "public";
    const isPickingDefault =
        chosenKind === null &&
        ((!publicForbidden && publicFirstPage.isPending) ||
            (!privateForbidden && privateFirstPage.isPending));
    const kind = chosenKind ?? defaultKind;

    const publicQuery = useQuery({
        queryKey: [
            "siteResourcesTable",
            "public",
            orgId,
            siteId,
            currentParams
        ],
        enabled: kind === "public" && !publicForbidden && !isInitialView,
        placeholderData: keepPreviousData,
        queryFn: () => fetchPublic(currentParams)
    });

    const privateQuery = useQuery({
        queryKey: [
            "siteResourcesTable",
            "private",
            orgId,
            siteId,
            currentParams
        ],
        enabled: kind === "private" && !privateForbidden && !isInitialView,
        placeholderData: keepPreviousData,
        queryFn: () => fetchPrivate(currentParams)
    });

    const activeQuery =
        kind === "public"
            ? isInitialView
                ? publicFirstPage
                : publicQuery
            : isInitialView
              ? privateFirstPage
              : privateQuery;
    const forbidden =
        kind === "public"
            ? publicForbidden ||
              (publicQuery.isError && isForbidden(publicQuery.error))
            : privateForbidden ||
              (privateQuery.isError && isForbidden(privateQuery.error));

    const privateModeLabel: Record<PrivateResourceRow["mode"], string> = {
        host: t("editInternalResourceDialogModeHost"),
        cidr: t("editInternalResourceDialogModeCidr"),
        http: t("editInternalResourceDialogModeHttp"),
        ssh: t("editInternalResourceDialogModeSsh"),
        inference: t("editInternalResourceDialogModeInference"),
        gateway: t("editInternalResourceDialogModeGateway")
    };

    let rows: Row[] = [];
    let rowCount = 0;
    const publicData = isInitialView ? publicFirstPage.data : publicQuery.data;
    const privateData = isInitialView
        ? privateFirstPage.data
        : privateQuery.data;
    if (isPickingDefault) {
        // Wait for both first pages before showing either kind.
    } else if (kind === "public" && publicData && !forbidden) {
        rows = publicData.resources.map((r) => ({
            id: r.resourceId,
            name: r.name,
            type: publicTypeLabel(r),
            access: <PublicAccess resource={r} />,
            editHref: `/${orgId}/settings/resources/public/${r.niceId}`
        }));
        rowCount = publicData.pagination.total;
    } else if (kind === "private" && privateData && !forbidden) {
        rows = privateData.siteResources.map((r) => ({
            id: r.siteResourceId,
            name: r.name,
            type: privateModeLabel[r.mode],
            access: <PrivateAccess row={r} />,
            editHref: getPrivateResourceSettingsHref(orgId, r.niceId)
        }));
        rowCount = privateData.pagination.total;
    }

    const columns: ExtendedColumnDef<Row>[] = [
        {
            accessorKey: "name",
            friendlyName: t("name"),
            header: () => <span className="p-3">{t("name")}</span>
        },
        {
            accessorKey: "type",
            friendlyName: t("type"),
            header: () => <span className="p-3">{t("type")}</span>,
            cell: ({ row }) => (
                <Badge variant="secondary">{row.original.type}</Badge>
            )
        },
        {
            id: "access",
            friendlyName: t("access"),
            header: () => <span className="p-3">{t("access")}</span>,
            cell: ({ row }) => row.original.access
        },
        {
            id: "actions",
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => (
                <div className="flex items-center justify-end">
                    <Link href={row.original.editHref}>
                        <Button variant="outline">
                            {t("edit")}
                            <ArrowRight className="ml-2 w-4 h-4" />
                        </Button>
                    </Link>
                </div>
            )
        }
    ];

    const handleSearch = useDebouncedCallback((value: string) => {
        setQuery(value.trim());
        setPagination((p) => ({ ...p, pageIndex: 0 }));
    }, 300);

    function handleKindChange(value: string) {
        setChosenKind(value as ResourceKind);
        setPagination((p) => ({ ...p, pageIndex: 0 }));
    }

    const emptyMessage = forbidden
        ? t("siteResourcesPermissionDenied")
        : isPickingDefault || activeQuery.isPending
          ? t("loading")
          : kind === "public"
            ? t("siteResourcesEmptyPublic")
            : t("siteResourcesEmptyPrivate");

    return (
        <ControlledDataTable
            columns={columns}
            rows={rows}
            tableId="site-resources"
            searchPlaceholder={t("resourcesSearch")}
            searchQuery={query}
            onSearch={handleSearch}
            filterExtras={
                <Select value={kind} onValueChange={handleKindChange}>
                    <SelectTrigger className="h-9 w-auto min-w-44">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="public">
                            {t("siteResourcesSectionPublic")}
                        </SelectItem>
                        <SelectItem value="private">
                            {t("siteResourcesSectionPrivate")}
                        </SelectItem>
                    </SelectContent>
                </Select>
            }
            pagination={pagination}
            rowCount={rowCount}
            onPaginationChange={setPagination}
            onRefresh={() => activeQuery.refetch()}
            isRefreshing={activeQuery.isFetching}
            stickyRightColumn="actions"
            emptyMessage={emptyMessage}
            getRowId={(row) => `${kind}-${row.id}`}
        />
    );
}

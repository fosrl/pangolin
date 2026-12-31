"use client";

import ActionMenuItems from "@app/components/ActionMenuItems";
import { useClientActions } from "@app/hooks/useClientActions";
import { Button } from "@app/components/ui/button";
import { ExtendedColumnDef } from "@app/components/ui/data-table";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import { useNavigationContext } from "@app/hooks/useNavigationContext";
import { useOptimisticLabels } from "@app/hooks/useOptimisticLabels";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { getNextSortOrder, getSortDirection } from "@app/lib/sortColumn";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { PaginationState } from "@tanstack/react-table";
import {
    ArrowDown01Icon,
    ArrowRight,
    ArrowUp10Icon,
    ChevronsUpDownIcon,
    CircleSlash,
    MoreHorizontal
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useMemo, useState, useTransition } from "react";
import { useDebouncedCallback } from "use-debounce";
import { ColumnFilterButton } from "./ColumnFilterButton";
import { ColumnMultiFilterButton } from "./ColumnMultiFilterButton";
import { LabelColumnFilterButton } from "./LabelColumnFilterButton";
import { LabelsTableCell } from "./LabelsTableCell";
import { Badge } from "./ui/badge";
import { ControlledDataTable } from "./ui/controlled-data-table";
import {
    productUpdatesQueries,
    type LatestVersionResponse
} from "@app/lib/queries";
import { useQuery } from "@tanstack/react-query";
import semver from "semver";
import { InfoPopup } from "./ui/info-popup";
import UserRoleBadges from "./UserRoleBadges";

export type ClientRow = {
    id: number;
    name: string;
    subnet: string;
    ipv6Address: string | null;
    // siteIds: string;
    mbIn: string;
    mbOut: string;
    orgId: string;
    online: boolean;
    olmVersion?: string;
    agentVersion?: string;
    olmUpdateAvailable: boolean;
    userId: string | null;
    username: string | null;
    userEmail: string | null;
    niceId: string;
    agent: string | null;
    archived?: boolean;
    blocked?: boolean;
    approvalState: "approved" | "pending" | "denied";
    labels?: Array<{
        labelId: number;
        name: string;
        color: string;
    }>;
    roleLabels: string[];
};

type FilterOption = { value: string; label: string };

type ClientTableProps = {
    machineClients: ClientRow[];
    orgId: string;
    pagination: PaginationState;
    rowCount: number;
    roleFilterOptions: FilterOption[];
};

export default function MachineClientsTable({
    machineClients,
    orgId,
    pagination,
    rowCount,
    roleFilterOptions
}: ClientTableProps) {
    const router = useRouter();

    const {
        navigate: filter,
        isNavigating: isFiltering,
        searchParams
    } = useNavigationContext();

    const t = useTranslations();

    const [isRefreshing, startRefreshTransition] = useTransition();
    const [isNavigatingToAddPage, startNavigation] = useTransition();
    const { getActions, dialogs: clientActionDialogs } = useClientActions({
        onChanged: () => startTransition(() => router.refresh()),
        onDeleted: () => startTransition(() => router.refresh())
    });

    const { isPaidUser } = usePaidStatus();
    const data = useQuery(productUpdatesQueries.latestVersion(true));

    const latestPlatformVersions = data.data?.data;

    const defaultMachineColumnVisibility = {
        subnet: false,
        ipv6Address: false,
        userId: false,
        niceId: false,
        labels: true
    };

    const refreshData = () => {
        startRefreshTransition(() => {
            try {
                router.refresh();
            } catch (error) {
                toast({
                    title: t("error"),
                    description: t("refreshError"),
                    variant: "destructive"
                });
            }
        });
    };

    // Check if there are any rows without userIds in the current view's data
    const hasRowsWithoutUserId = useMemo(() => {
        return machineClients.some((client) => !client.userId) ?? false;
    }, [machineClients]);

    const columns: ExtendedColumnDef<ClientRow>[] = useMemo(() => {
        const baseColumns: ExtendedColumnDef<ClientRow>[] = [
            {
                accessorKey: "name",
                enableHiding: false,
                friendlyName: t("name"),
                header: () => {
                    const nameOrder = getSortDirection("name", searchParams);
                    const Icon =
                        nameOrder === "asc"
                            ? ArrowDown01Icon
                            : nameOrder === "desc"
                              ? ArrowUp10Icon
                              : ChevronsUpDownIcon;

                    return (
                        <Button
                            variant="ghost"
                            onClick={() => toggleSort("name")}
                            className="px-3"
                        >
                            {t("name")}
                            <Icon className="ml-2 h-4 w-4" />
                        </Button>
                    );
                },
                cell: ({ row }) => {
                    const r = row.original;
                    return (
                        <div className="flex items-center gap-2">
                            <span>{r.name}</span>
                            {r.archived && (
                                <Badge variant="secondary">
                                    {t("archived")}
                                </Badge>
                            )}
                            {r.blocked && (
                                <Badge
                                    variant="destructive"
                                    className="flex items-center gap-1"
                                >
                                    <CircleSlash className="h-3 w-3" />
                                    {t("blocked")}
                                </Badge>
                            )}
                        </div>
                    );
                }
            },
            {
                accessorKey: "niceId",
                friendlyName: "Identifier",
                header: () => <span className="px-3">{t("identifier")}</span>
            },
            {
                accessorKey: "online",
                friendlyName: t("status"),
                header: () => {
                    return (
                        <ColumnFilterButton
                            options={[
                                {
                                    value: "true",
                                    label: t("connected")
                                },
                                {
                                    value: "false",
                                    label: t("disconnected")
                                }
                            ]}
                            selectedValue={
                                searchParams.get("online") ?? undefined
                            }
                            onValueChange={(value) =>
                                handleFilterChange("online", value)
                            }
                            searchPlaceholder={t("searchPlaceholder")}
                            emptyMessage={t("emptySearchOptions")}
                            label={t("status")}
                            className="p-3"
                        />
                    );
                },
                cell: ({ row }) => {
                    const originalRow = row.original;
                    if (originalRow.online) {
                        return (
                            <span className="flex items-center space-x-2">
                                <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                                <span>{t("connected")}</span>
                            </span>
                        );
                    } else {
                        return (
                            <span className="flex items-center space-x-2">
                                <div className="w-2 h-2 bg-neutral-500 rounded-full"></div>
                                <span>{t("disconnected")}</span>
                            </span>
                        );
                    }
                }
            },
            {
                accessorKey: "mbIn",
                friendlyName: t("dataIn"),
                header: () => {
                    const dataInOrder = getSortDirection(
                        "megabytesIn",
                        searchParams
                    );

                    const Icon =
                        dataInOrder === "asc"
                            ? ArrowDown01Icon
                            : dataInOrder === "desc"
                              ? ArrowUp10Icon
                              : ChevronsUpDownIcon;
                    return (
                        <Button
                            variant="ghost"
                            onClick={() => toggleSort("megabytesIn")}
                        >
                            {t("dataIn")}
                            <Icon className="ml-2 h-4 w-4" />
                        </Button>
                    );
                }
            },
            {
                accessorKey: "mbOut",
                friendlyName: t("dataOut"),
                header: () => {
                    const dataOutOrder = getSortDirection(
                        "megabytesOut",
                        searchParams
                    );

                    const Icon =
                        dataOutOrder === "asc"
                            ? ArrowDown01Icon
                            : dataOutOrder === "desc"
                              ? ArrowUp10Icon
                              : ChevronsUpDownIcon;
                    return (
                        <Button
                            variant="ghost"
                            onClick={() => toggleSort("megabytesOut")}
                        >
                            {t("dataOut")}
                            <Icon className="ml-2 h-4 w-4" />
                        </Button>
                    );
                }
            },
            {
                accessorKey: "client",
                friendlyName: t("agent"),
                header: () => (
                    <ColumnFilterButton
                        options={[
                            {
                                value: "macos",
                                label: "Pangolin macOS"
                            },
                            {
                                value: "ios",
                                label: "Pangolin iOS"
                            },
                            {
                                value: "ipados",
                                label: "Pangolin iPadOS"
                            },
                            {
                                value: "android",
                                label: "Pangolin Android"
                            },
                            {
                                value: "windows",
                                label: "Pangolin Windows"
                            },
                            {
                                value: "cli",
                                label: "Pangolin CLI"
                            },
                            {
                                value: "olm",
                                label: "Olm CLI"
                            },
                            {
                                value: "unknown",
                                label: t("unknown")
                            }
                        ]}
                        selectedValue={searchParams.get("agent") ?? undefined}
                        onValueChange={(value) =>
                            handleFilterChange("agent", value)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                        label={t("agent")}
                        className="p-3"
                    />
                ),
                cell: ({ row }) => {
                    const originalRow = row.original;

                    const agentVersionMap: Record<string, string> = {
                        "Pangolin Windows": "windows",
                        "Pangolin Android": "android",
                        "Pangolin iOS": "ios",
                        "Pangolin iPadOS": "ios",
                        "Pangolin macOS": "mac",
                        "Pangolin CLI": "cli",
                        "Olm CLI": "olm"
                    };

                    // agentVersion was added after olmVersion, and older olm
                    // clients report the app version in olmVersion, so fall
                    // back to it for rows that have not re-registered yet.
                    const displayedVersion =
                        originalRow.agentVersion ?? originalRow.olmVersion;

                    let updateAvailable = false;

                    if (
                        displayedVersion &&
                        originalRow.agent &&
                        latestPlatformVersions
                    ) {
                        const agent = agentVersionMap[
                            originalRow.agent
                        ] as keyof LatestVersionResponse;

                        if (agent in latestPlatformVersions) {
                            const latestAgentVersion =
                                latestPlatformVersions[agent];

                            updateAvailable = Boolean(
                                semver.valid(displayedVersion) &&
                                semver.lt(
                                    displayedVersion,
                                    latestAgentVersion.latestVersion
                                )
                            );
                        }
                    }

                    return (
                        <div className="flex items-center space-x-1">
                            {originalRow.agent && displayedVersion ? (
                                <Badge variant="secondary">
                                    {originalRow.agent +
                                        " v" +
                                        displayedVersion}
                                </Badge>
                            ) : (
                                "-"
                            )}
                            {updateAvailable && (
                                <InfoPopup info={t("updateAvailableInfo")} />
                            )}
                        </div>
                    );
                }
            },
            {
                accessorKey: "subnet",
                friendlyName: t("address"),
                header: () => <span className="px-3">{t("address")}</span>
            },
            {
                accessorKey: "ipv6Address",
                friendlyName: t("ipv6Address"),
                header: () => <span className="px-3">{t("ipv6Address")}</span>,
                cell: ({ row }) => row.original.ipv6Address ?? "-"
            },
            {
                id: "role",
                accessorFn: (row) => row.roleLabels.join(", "),
                friendlyName: t("roles"),
                header: () => (
                    <ColumnMultiFilterButton
                        options={roleFilterOptions}
                        selectedValues={searchParams.getAll("role_id")}
                        onSelectedValuesChange={(values) =>
                            handleFilterChange("role_id", values)
                        }
                        searchPlaceholder={t("searchPlaceholder")}
                        emptyMessage={t("emptySearchOptions")}
                        label={t("roles")}
                        className="p-3"
                    />
                ),
                cell: ({ row }) => (
                    <UserRoleBadges roleLabels={row.original.roleLabels} />
                )
            },
            {
                id: "labels",
                accessorKey: "labels",
                header: () => (
                    <LabelColumnFilterButton
                        orgId={orgId}
                        selectedValues={searchParams.getAll("labels")}
                        onSelectedValuesChange={(value) =>
                            handleFilterChange("labels", value)
                        }
                        label={t("labels")}
                        className="p-3"
                    />
                ),
                cell: ({ row }: { row: { original: ClientRow } }) => (
                    <MachineClientLabelCell
                        client={row.original}
                        orgId={orgId}
                    />
                )
            }
        ];

        // Only include actions column if there are rows without userIds
        if (hasRowsWithoutUserId) {
            baseColumns.push({
                id: "actions",
                enableHiding: false,
                header: () => <span className="p-3"></span>,
                cell: ({ row }) => {
                    const clientRow = row.original;
                    return !clientRow.userId ? (
                        <div className="flex items-center gap-2 justify-end">
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        className="h-8 w-8 p-0"
                                    >
                                        <span className="sr-only">
                                            Open menu
                                        </span>
                                        <MoreHorizontal className="h-4 w-4" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    <ActionMenuItems
                                        actions={getActions({
                                            id: clientRow.id,
                                            name: clientRow.name,
                                            orgId: clientRow.orgId,
                                            userId: clientRow.userId,
                                            archived: clientRow.archived,
                                            blocked: clientRow.blocked,
                                            approvalState:
                                                clientRow.approvalState
                                        })}
                                    />
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <Link
                                href={`/${clientRow.orgId}/settings/clients/machine/${clientRow.niceId}`}
                            >
                                <Button variant={"outline"}>
                                    {t("edit")}
                                    <ArrowRight className="ml-2 w-4 h-4" />
                                </Button>
                            </Link>
                        </div>
                    ) : null;
                }
            });
        }

        return baseColumns;
    }, [hasRowsWithoutUserId, orgId, t, searchParams, roleFilterOptions]);

    function handleFilterChange(
        column: string,
        value: string | null | undefined | string[]
    ) {
        searchParams.delete(column);
        searchParams.delete("page");

        if (typeof value === "string") {
            searchParams.set(column, value);
        } else if (value) {
            for (const val of value) {
                searchParams.append(column, val);
            }
        }

        filter({
            searchParams
        });
    }

    function toggleSort(column: string) {
        const newSearch = getNextSortOrder(column, searchParams);

        filter({
            searchParams: newSearch
        });
    }

    const handlePaginationChange = (newPage: PaginationState) => {
        searchParams.set("page", (newPage.pageIndex + 1).toString());
        searchParams.set("pageSize", newPage.pageSize.toString());
        filter({
            searchParams
        });
    };

    const handleSearchChange = useDebouncedCallback((query: string) => {
        searchParams.set("query", query);
        searchParams.delete("page");
        filter({
            searchParams
        });
    }, 300);

    return (
        <>
            {clientActionDialogs}
            <ControlledDataTable
                columns={columns}
                rows={machineClients}
                tableId="machine-clients"
                searchPlaceholder={t("machinesSearch")}
                searchQuery={searchParams.get("query")?.toString()}
                onAdd={() =>
                    startNavigation(() =>
                        router.push(`/${orgId}/settings/clients/machine/create`)
                    )
                }
                pagination={pagination}
                rowCount={rowCount}
                addButtonText={t("createClient")}
                onRefresh={refreshData}
                isRefreshing={isRefreshing || isFiltering}
                onSearch={handleSearchChange}
                onPaginationChange={handlePaginationChange}
                isNavigatingToAddPage={isNavigatingToAddPage}
                enableColumnVisibility
                columnVisibility={defaultMachineColumnVisibility}
                stickyLeftColumn="name"
                stickyRightColumn="actions"
            />
        </>
    );
}

type MachineClientLabelCellProps = {
    client: ClientRow;
    orgId: string;
};

function MachineClientLabelCell({
    client,
    orgId
}: MachineClientLabelCellProps) {
    const { localLabels, refresh, toggleLabel } = useOptimisticLabels({
        serverLabels: client.labels,
        orgId,
        entityId: client.id,
        entityIdField: "clientId"
    });

    return (
        <LabelsTableCell
            orgId={orgId}
            selectedLabels={localLabels}
            onToggleLabel={toggleLabel}
            onClosePopover={() => startTransition(refresh)}
        />
    );
}

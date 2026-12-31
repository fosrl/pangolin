"use client";

import { Timestamp } from "@app/components/Timestamp";
import ActionMenuItems from "@app/components/ActionMenuItems";
import { useClientActions } from "@app/hooks/useClientActions";
import { Button } from "@app/components/ui/button";
import { ExtendedColumnDef } from "@app/components/ui/data-table";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useNavigationContext } from "@app/hooks/useNavigationContext";
import { getNextSortOrder, getSortDirection } from "@app/lib/sortColumn";
import { toast } from "@app/hooks/useToast";
import {
    DeviceAgentBadge,
    DeviceBlockedBadge,
    DeviceOnlineStatus,
    DevicePostureStatus
} from "@app/components/DeviceStatusCells";
import {
    DeviceFingerprintDetails,
    DevicePlatformIcon,
    type DeviceFingerprintInfo
} from "@app/components/DeviceFingerprint";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import { build } from "@server/build";
import type { PostureStatus } from "@server/lib/devicePostureChecks";
import type { PaginationState } from "@tanstack/react-table";
import {
    ArrowDown01Icon,
    ArrowRight,
    ArrowUp10Icon,
    ArrowUpRight,
    ChevronsUpDownIcon,
    MoreHorizontal
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { useDebouncedCallback } from "use-debounce";
import ClientDownloadBanner from "./ClientDownloadBanner";
import DevicePostureBanner from "./DevicePostureBanner";
import { ColumnEntityFilter } from "./ColumnEntityFilter";
import { ColumnFilterButton } from "./ColumnFilterButton";
import IdpTypeBadge from "./IdpTypeBadge";
import { UserSelector, type SelectedUser } from "./user-selector";
import { Badge } from "./ui/badge";
import { ControlledDataTable } from "./ui/controlled-data-table";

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
    userType: string | null;
    idpName: string | null;
    idpVariant: string | null;
    niceId: string;
    agent: string | null;
    approvalState: "approved" | "pending" | "denied" | null;
    archived?: boolean;
    blocked?: boolean;
    /** Blocked in every org by the device's user, from their profile */
    blockedByUser?: boolean;
    fingerprint?: DeviceFingerprintInfo | null;
    firstSeen: number | null;
    lastSeen: number | null;
    postureStatus: PostureStatus;
};

type ClientTableProps = {
    userClients: ClientRow[];
    orgId: string;
    pagination: PaginationState;
    rowCount: number;
    initialFilterUser?: SelectedUser | null;
    /** suggest setting up device posture, in place of the download banner */
    showPostureBanner?: boolean;
};

export default function UserDevicesTable({
    userClients,
    orgId,
    pagination,
    rowCount,
    initialFilterUser = null,
    showPostureBanner = false
}: ClientTableProps) {
    const router = useRouter();
    const t = useTranslations();
    const { env } = useEnvContext();
    const showPosture = !env.flags.disableEnterpriseFeatures;

    const [userFilterOpen, setUserFilterOpen] = useState(false);

    const {
        navigate: filter,
        isNavigating: isFiltering,
        searchParams
    } = useNavigationContext();
    const [isRefreshing, startTransition] = useTransition();
    const { getActions, dialogs: clientActionDialogs } = useClientActions({
        onChanged: () => startTransition(() => router.refresh()),
        onDeleted: () => startTransition(() => router.refresh())
    });

    const userIdQ = searchParams.get("userId");
    const selectedUser: SelectedUser | null = useMemo(() => {
        if (!userIdQ) {
            return null;
        }
        if (initialFilterUser && initialFilterUser.id === userIdQ) {
            return initialFilterUser;
        }
        return { id: userIdQ, text: userIdQ };
    }, [initialFilterUser, userIdQ]);

    const defaultUserColumnVisibility = {
        subnet: false,
        ipv6Address: false,
        niceId: false,
        firstSeen: false,
        lastSeen: false
    };

    const refreshData = () => {
        startTransition(() => {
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
        return userClients.some((client) => !client.userId);
    }, [userClients]);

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

    function selectUser(user: SelectedUser | null) {
        searchParams.delete("page");
        if (user?.id) {
            searchParams.set("userId", user.id);
        } else {
            searchParams.delete("userId");
        }
        filter({ searchParams });
        setUserFilterOpen(false);
    }

    function toggleSort(column: string) {
        const newSearch = getNextSortOrder(column, searchParams);

        filter({
            searchParams: newSearch
        });
    }

    const columns: ExtendedColumnDef<ClientRow>[] = useMemo(() => {
        const baseColumns: ExtendedColumnDef<ClientRow>[] = [
            {
                accessorKey: "name",
                enableHiding: false,
                friendlyName: t("name"),
                header: () => <span className="px-3">{t("name")}</span>,
                cell: ({ row }) => {
                    const r = row.original;
                    return (
                        <div className="flex items-center gap-2">
                            <DevicePlatformIcon
                                platform={r.fingerprint?.platform}
                            />
                            <span>{r.name}</span>
                            {r.archived && (
                                <Badge variant="secondary">
                                    {t("archived")}
                                </Badge>
                            )}
                            <DeviceBlockedBadge
                                blocked={r.blocked}
                                blockedByUser={r.blockedByUser}
                            />
                            {r.approvalState === "pending" && (
                                <Badge
                                    variant="outlinePrimary"
                                    className="flex items-center gap-1"
                                >
                                    {t("pendingApproval")}
                                </Badge>
                            )}
                        </div>
                    );
                }
            },
            {
                accessorKey: "niceId",
                friendlyName: t("identifier"),
                header: () => <span className="px-3">{t("identifier")}</span>
            },
            {
                accessorKey: "userEmail",
                friendlyName: t("users"),
                header: () => (
                    <ColumnEntityFilter
                        label={t("users")}
                        open={userFilterOpen}
                        onOpenChange={setUserFilterOpen}
                        selectedName={selectedUser?.text}
                        clearLabel={t("resourceSessionsFilterAnyUser")}
                        onClear={() => {
                            selectUser(null);
                        }}
                    >
                        <UserSelector
                            orgId={orgId}
                            selectedUser={selectedUser}
                            allowClear={false}
                            onSelectUser={selectUser}
                        />
                    </ColumnEntityFilter>
                ),
                cell: ({ row }) => {
                    const r = row.original;
                    return r.userId ? (
                        <div className="flex items-center gap-2">
                            <Link
                                href={`/${r.orgId}/settings/access/users/${r.userId}`}
                            >
                                <Button variant="outline" size="sm">
                                    {getUserDisplayName({
                                        email: r.userEmail,
                                        username: r.username
                                    }) || r.userId}
                                    <ArrowUpRight className="ml-2 h-3 w-3" />
                                </Button>
                            </Link>
                            {(r.userType ?? "internal") !== "internal" && (
                                <IdpTypeBadge
                                    type={r.userType ?? "oidc"}
                                    name={
                                        r.idpName?.trim()
                                            ? r.idpName
                                            : t("idpNameInternal")
                                    }
                                    variant={r.idpVariant ?? undefined}
                                />
                            )}
                        </div>
                    ) : (
                        "-"
                    );
                }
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
                cell: ({ row }) => (
                    <DeviceOnlineStatus online={row.original.online} />
                )
            },
            ...(showPosture
                ? [
                      {
                          accessorKey: "postureStatus",
                          friendlyName: t("devicePosture"),
                          header: () => (
                              <ColumnFilterButton
                                  options={[
                                      {
                                          value: "passing",
                                          label: t("devicePosturePassing")
                                      },
                                      {
                                          value: "failing",
                                          label: t("devicePostureFailing")
                                      },
                                      {
                                          value: "unknown",
                                          label: t("devicePostureNotReported")
                                      },
                                      {
                                          value: "none",
                                          label: t("devicePostureNoPolicy")
                                      }
                                  ]}
                                  selectedValue={
                                      searchParams.get("posture") ?? undefined
                                  }
                                  onValueChange={(value) =>
                                      handleFilterChange("posture", value)
                                  }
                                  searchPlaceholder={t("searchPlaceholder")}
                                  emptyMessage={t("emptySearchOptions")}
                                  label={t("devicePosture")}
                                  className="p-3"
                              />
                          ),
                          cell: ({ row }) => (
                              <DevicePostureStatus
                                  status={row.original.postureStatus}
                              />
                          )
                      } satisfies ExtendedColumnDef<ClientRow>
                  ]
                : []),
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
                cell: ({ row }) => (
                    <DeviceAgentBadge
                        agent={row.original.agent}
                        agentVersion={row.original.agentVersion}
                        olmVersion={row.original.olmVersion}
                    />
                )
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
                accessorKey: "firstSeen",
                friendlyName: t("firstSeen"),
                header: () => {
                    const firstSeenOrder = getSortDirection(
                        "firstSeen",
                        searchParams
                    );

                    const Icon =
                        firstSeenOrder === "asc"
                            ? ArrowDown01Icon
                            : firstSeenOrder === "desc"
                              ? ArrowUp10Icon
                              : ChevronsUpDownIcon;
                    return (
                        <Button
                            variant="ghost"
                            onClick={() => toggleSort("firstSeen")}
                        >
                            {t("firstSeen")}
                            <Icon className="ml-2 h-4 w-4" />
                        </Button>
                    );
                },
                cell: ({ row }) => {
                    const firstSeen = row.original.firstSeen;
                    if (!firstSeen) return "-";
                    return <Timestamp value={firstSeen} unit="s" />;
                }
            },
            {
                accessorKey: "lastSeen",
                friendlyName: t("lastSeen"),
                header: () => {
                    const lastSeenOrder = getSortDirection(
                        "lastSeen",
                        searchParams
                    );

                    const Icon =
                        lastSeenOrder === "asc"
                            ? ArrowDown01Icon
                            : lastSeenOrder === "desc"
                              ? ArrowUp10Icon
                              : ChevronsUpDownIcon;
                    return (
                        <Button
                            variant="ghost"
                            onClick={() => toggleSort("lastSeen")}
                        >
                            {t("lastSeen")}
                            <Icon className="ml-2 h-4 w-4" />
                        </Button>
                    );
                },
                cell: ({ row }) => {
                    const lastSeen = row.original.lastSeen;
                    if (!lastSeen) return "-";
                    return <Timestamp value={lastSeen} unit="s" />;
                }
            }
        ];

        baseColumns.push({
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const clientRow = row.original;
                return (
                    <div className="flex items-center gap-2 justify-end">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" className="h-8 w-8 p-0">
                                    <span className="sr-only">Open menu</span>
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
                                        approvalState: clientRow.approvalState
                                    })}
                                />
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <Link
                            href={`/${clientRow.orgId}/settings/clients/user/${clientRow.niceId}`}
                        >
                            <Button variant={"outline"}>
                                {t("viewDetails")}
                                <ArrowRight className="ml-2 w-4 h-4" />
                            </Button>
                        </Link>
                    </div>
                );
            }
        });

        return baseColumns;
    }, [
        hasRowsWithoutUserId,
        t,
        getSortDirection,
        toggleSort,
        orgId,
        userFilterOpen,
        selectedUser,
        showPosture
    ]);

    const statusFilterOptions = useMemo(() => {
        const allOptions = [
            {
                id: "active",
                label: t("active"),
                value: "active"
            },
            {
                id: "pending",
                label: t("pendingApproval"),
                value: "pending"
            },
            {
                id: "denied",
                label: t("deniedApproval"),
                value: "denied"
            },
            {
                id: "archived",
                label: t("archived"),
                value: "archived"
            },
            {
                id: "blocked",
                label: t("blocked"),
                value: "blocked"
            }
        ];

        if (build === "oss") {
            return allOptions.filter(
                (option) =>
                    option.value !== "pending" && option.value !== "denied"
            );
        }

        return allOptions;
    }, [t]);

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

    function renderExpandedRow(client: ClientRow) {
        return <DeviceFingerprintDetails fingerprint={client.fingerprint} />;
    }

    return (
        <>
            {clientActionDialogs}
            {showPostureBanner ? (
                <DevicePostureBanner orgId={orgId} />
            ) : (
                <ClientDownloadBanner />
            )}

            <ControlledDataTable
                columns={columns}
                rows={userClients || []}
                tableId="user-clients"
                searchPlaceholder={t("userDevicesSearch")}
                onRefresh={refreshData}
                isRefreshing={isRefreshing || isFiltering}
                enableColumnVisibility
                columnVisibility={defaultUserColumnVisibility}
                onSearch={handleSearchChange}
                onPaginationChange={handlePaginationChange}
                searchQuery={searchParams.get("query")?.toString()}
                pagination={pagination}
                rowCount={rowCount}
                stickyLeftColumn="name"
                stickyRightColumn="actions"
                renderExpandedRow={renderExpandedRow}
                getRowId={(client) => String(client.id)}
                filters={[
                    {
                        id: "status",
                        label: t("status") || "Status",
                        multiSelect: true,
                        displayMode: "calculated",
                        options: statusFilterOptions,
                        onValueChange: (selectedValues: string[]) => {
                            handleFilterChange("status", selectedValues);
                        },
                        values: searchParams.getAll("status")
                    }
                ]}
            />
        </>
    );
}

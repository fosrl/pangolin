"use client";

import ActionMenuItems from "@app/components/ActionMenuItems";
import { useAdminUserActions } from "@app/hooks/useAdminUserActions";
import { useUserContext } from "@app/hooks/useUserContext";
import { ColumnFilterButton } from "@app/components/ColumnFilterButton";
import { Button } from "@app/components/ui/button";
import {
    ControlledDataTable,
    type ExtendedColumnDef
} from "@app/components/ui/controlled-data-table";
import { useNavigationContext } from "@app/hooks/useNavigationContext";
import { toast } from "@app/hooks/useToast";
import { getNextSortOrder, getSortDirection } from "@app/lib/sortColumn";
import { type PaginationState } from "@tanstack/react-table";
import {
    ArrowDown01Icon,
    ArrowRight,
    ArrowUp10Icon,
    ChevronsUpDownIcon,
    MoreHorizontal,
    ShieldUserIcon
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useDebouncedCallback } from "use-debounce";
import z from "zod";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger
} from "./ui/tooltip";

export type GlobalUserRow = {
    id: string;
    name: string | null;
    username: string;
    email: string | null;
    type: string;
    idpId: number | null;
    idpName: string;
    dateCreated: string;
    twoFactorEnabled: boolean | null;
    twoFactorSetupRequested: boolean | null;
    serverAdmin?: boolean;
};

type FilterOption = { value: string; label: string };

type Props = {
    users: GlobalUserRow[];
    pagination: PaginationState;
    rowCount: number;
    idpFilterOptions: FilterOption[];
};

export default function UsersTable({
    users,
    pagination,
    rowCount,
    idpFilterOptions
}: Props) {
    const router = useRouter();
    const t = useTranslations();

    const user = useUserContext();

    const { getActions, dialogs: userActionDialogs } = useAdminUserActions({
        onChanged: () => startTransition(() => router.refresh()),
        onDeleted: () => router.refresh()
    });

    const [isRefreshing, startTransition] = useTransition();
    const {
        navigate: filter,
        isNavigating: isFiltering,
        searchParams,
        pathname
    } = useNavigationContext();

    const idpIdParamSchema = z
        .union([z.literal("internal"), z.string().regex(/^\d+$/)])
        .optional()
        .catch(undefined);

    const twoFactorFilterSchema = z
        .enum(["true", "false"])
        .optional()
        .catch(undefined);

    const serverAdminFilterSchema = z
        .enum(["true", "false"])
        .optional()
        .catch(undefined);

    function handleFilterChange(
        column: string,
        value: string | undefined | null
    ) {
        const sp = new URLSearchParams(searchParams);
        sp.delete(column);
        sp.delete("page");

        if (value) {
            sp.set(column, value);
        }
        startTransition(() => router.push(`${pathname}?${sp.toString()}`));
    }

    const refreshData = async () => {
        startTransition(async () => {
            try {
                await new Promise((resolve) => setTimeout(resolve, 200));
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

    const columns: ExtendedColumnDef<GlobalUserRow>[] = [
        {
            accessorKey: "id",
            friendlyName: "ID",
            header: () => <span className="p-3">ID</span>
        },
        {
            accessorKey: "username",
            enableHiding: false,
            friendlyName: t("username"),
            header: () => {
                const sortOrder = getSortDirection("username", searchParams);
                const Icon =
                    sortOrder === "asc"
                        ? ArrowDown01Icon
                        : sortOrder === "desc"
                          ? ArrowUp10Icon
                          : ChevronsUpDownIcon;
                return (
                    <Button
                        variant="ghost"
                        className="p-3"
                        onClick={() => toggleSort("username")}
                    >
                        {t("username")}
                        <Icon className="ml-2 h-4 w-4" />
                    </Button>
                );
            },
            cell: ({ row }) => (
                <span className="inline-flex gap-1 items-center">
                    {row.original.username}{" "}
                    {row.original.id === user.user.userId && (
                        <>
                            <span className="text-muted-foreground">
                                &middot;
                            </span>{" "}
                            <span className="text-primary">you</span>
                        </>
                    )}
                    {row.original.serverAdmin && (
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <ShieldUserIcon className="text-primary size-4 flex-none" />
                                </TooltipTrigger>
                                <TooltipContent>
                                    {t("serverAdmin")}
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    )}
                </span>
            )
        },
        {
            accessorKey: "email",
            friendlyName: t("email"),
            header: () => {
                const sortOrder = getSortDirection("email", searchParams);
                const Icon =
                    sortOrder === "asc"
                        ? ArrowDown01Icon
                        : sortOrder === "desc"
                          ? ArrowUp10Icon
                          : ChevronsUpDownIcon;
                return (
                    <Button
                        variant="ghost"
                        className="p-3"
                        onClick={() => toggleSort("email")}
                    >
                        {t("email")}
                        <Icon className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            accessorKey: "name",
            friendlyName: t("name"),
            header: () => {
                const sortOrder = getSortDirection("name", searchParams);
                const Icon =
                    sortOrder === "asc"
                        ? ArrowDown01Icon
                        : sortOrder === "desc"
                          ? ArrowUp10Icon
                          : ChevronsUpDownIcon;
                return (
                    <Button
                        variant="ghost"
                        className="p-3"
                        onClick={() => toggleSort("name")}
                    >
                        {t("name")}
                        <Icon className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            accessorKey: "idpName",
            friendlyName: t("identityProvider"),
            header: () => (
                <ColumnFilterButton
                    options={idpFilterOptions}
                    selectedValue={idpIdParamSchema.parse(
                        searchParams.get("idp_id") ?? undefined
                    )}
                    onValueChange={(value) =>
                        handleFilterChange("idp_id", value)
                    }
                    searchPlaceholder={t("searchPlaceholder")}
                    emptyMessage={t("emptySearchOptions")}
                    label={t("identityProvider")}
                    className="p-3"
                />
            )
        },
        {
            accessorKey: "twoFactorEnabled",
            friendlyName: t("twoFactor"),
            header: () => (
                <ColumnFilterButton
                    options={[
                        { value: "true", label: t("enabled") },
                        { value: "false", label: t("disabled") }
                    ]}
                    selectedValue={twoFactorFilterSchema.parse(
                        searchParams.get("two_factor") ?? undefined
                    )}
                    onValueChange={(value) =>
                        handleFilterChange("two_factor", value)
                    }
                    searchPlaceholder={t("searchPlaceholder")}
                    emptyMessage={t("emptySearchOptions")}
                    label={t("twoFactor")}
                    className="p-3"
                />
            ),
            cell: ({ row }) => {
                const userRow = row.original;
                return (
                    <div className="flex flex-row items-center gap-2">
                        <span>
                            {userRow.twoFactorEnabled ||
                            userRow.twoFactorSetupRequested ? (
                                <span className="text-green-500">
                                    {t("enabled")}
                                </span>
                            ) : (
                                <span>{t("disabled")}</span>
                            )}
                        </span>
                    </div>
                );
            }
        },
        {
            accessorKey: "serverAdmin",
            friendlyName: t("serverAdmin"),
            header: () => (
                <ColumnFilterButton
                    options={[
                        { value: "true", label: t("yes") },
                        { value: "false", label: t("no") }
                    ]}
                    selectedValue={serverAdminFilterSchema.parse(
                        searchParams.get("server_admin") ?? undefined
                    )}
                    onValueChange={(value) =>
                        handleFilterChange("server_admin", value)
                    }
                    searchPlaceholder={t("searchPlaceholder")}
                    emptyMessage={t("emptySearchOptions")}
                    label={t("serverAdmin")}
                    className="p-3"
                />
            ),
            cell: ({ row }) => (
                <span>
                    {row.original.serverAdmin ? (
                        <span>{t("yes")}</span>
                    ) : (
                        <span>{t("no")}</span>
                    )}
                </span>
            )
        },
        {
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const r = row.original;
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
                                <ActionMenuItems actions={getActions(r)} />
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <Button
                            variant={"outline"}
                            onClick={() => {
                                router.push(`/admin/users/${r.id}`);
                            }}
                        >
                            {t("edit")}
                            <ArrowRight className="ml-2 w-4 h-4" />
                        </Button>
                    </div>
                );
            }
        }
    ];

    return (
        <>
            {userActionDialogs}

            <ControlledDataTable
                columns={columns}
                rows={users}
                tableId="admin-users-table"
                searchPlaceholder={t("userSearch")}
                pagination={pagination}
                onPaginationChange={handlePaginationChange}
                searchQuery={searchParams.get("query")?.toString()}
                onSearch={handleSearchChange}
                onRefresh={refreshData}
                isRefreshing={isRefreshing || isFiltering}
                rowCount={rowCount}
                enableColumnVisibility
                stickyLeftColumn="username"
                stickyRightColumn="actions"
            />
        </>
    );
}

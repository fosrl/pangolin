"use client";

import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import CopyToClipboard from "@app/components/CopyToClipboard";
import { Timestamp } from "@app/components/Timestamp";
import { Button } from "@app/components/ui/button";
import {
    DataTable,
    type ExtendedColumnDef
} from "@app/components/ui/data-table";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type { DnsBlockListSummary } from "@server/routers/dnsBlocking/types";
import {
    AlertTriangle,
    ArrowRight,
    ArrowUpDown,
    MoreHorizontal
} from "lucide-react";
import { Badge } from "@app/components/ui/badge";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

type DnsBlockListsTableProps = {
    orgId: string;
    lists: DnsBlockListSummary[];
};

export default function DnsBlockListsTable({
    orgId,
    lists
}: DnsBlockListsTableProps) {
    const router = useRouter();
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const [selected, setSelected] = useState<DnsBlockListSummary | null>(null);
    const [isDeleteOpen, setIsDeleteOpen] = useState(false);
    const [isRefreshing, startRefresh] = useTransition();
    const [, startNavigation] = useTransition();

    async function deleteList(list: DnsBlockListSummary) {
        try {
            await api.delete(
                `/org/${orgId}/dns-block-list/${list.dnsBlockListId}`
            );
            toast({
                title: t("success"),
                description: t("dnsBlockListDeleted")
            });
            setIsDeleteOpen(false);
            setSelected(null);
            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("dnsBlockListErrorDelete"),
                description: formatAxiosError(e)
            });
        }
    }

    const columns: ExtendedColumnDef<DnsBlockListSummary>[] = [
        {
            accessorKey: "name",
            enableHiding: false,
            friendlyName: t("name"),
            header: ({ column }) => (
                <Button
                    variant="ghost"
                    onClick={() =>
                        column.toggleSorting(column.getIsSorted() === "asc")
                    }
                >
                    {t("name")}
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                </Button>
            )
        },
        {
            accessorKey: "description",
            friendlyName: t("description"),
            header: () => <span className="p-3">{t("description")}</span>,
            cell: ({ row }) => row.original.description || "-"
        },
        {
            accessorKey: "listType",
            friendlyName: t("dnsListType"),
            header: () => <span className="p-3">{t("dnsListType")}</span>,
            cell: ({ row }) =>
                row.original.listType === "allow" ? (
                    <Badge variant="green">{t("dnsListTypeAllow")}</Badge>
                ) : (
                    <Badge variant="secondary">{t("dnsListTypeBlock")}</Badge>
                )
        },
        {
            accessorKey: "sourceUrl",
            friendlyName: t("dnsListSource"),
            header: () => <span className="p-3">{t("dnsListSource")}</span>,
            cell: ({ row }) => {
                const list = row.original;
                if (!list.sourceUrl) return t("dnsListSourceCustom");
                return (
                    <div className="flex min-w-0 max-w-64 items-center gap-2">
                        <CopyToClipboard text={list.sourceUrl} isLink={true} />
                        {list.lastFetchError && (
                            <span
                                className="shrink-0"
                                title={list.lastFetchError}
                            >
                                <AlertTriangle className="size-4 text-red-500" />
                            </span>
                        )}
                    </div>
                );
            }
        },
        {
            accessorKey: "domainCount",
            friendlyName: t("dnsBlockListDomains"),
            header: ({ column }) => (
                <Button
                    variant="ghost"
                    onClick={() =>
                        column.toggleSorting(column.getIsSorted() === "asc")
                    }
                >
                    {t("dnsBlockListDomains")}
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                </Button>
            ),
            cell: ({ row }) =>
                t("dnsBlockListDomainCount", {
                    count: row.original.domainCount
                })
        },
        {
            accessorKey: "showBlockPage",
            friendlyName: t("dnsBlockListShowPlaceholderPage"),
            header: () => (
                <span className="p-3">
                    {t("dnsBlockListShowPlaceholderPage")}
                </span>
            ),
            cell: ({ row }) =>
                row.original.listType === "allow"
                    ? "-"
                    : row.original.showBlockPage
                      ? t("yes")
                      : t("no")
        },
        {
            accessorKey: "updatedAt",
            friendlyName: t("dnsBlockListLastUpdated"),
            header: ({ column }) => (
                <Button
                    variant="ghost"
                    onClick={() =>
                        column.toggleSorting(column.getIsSorted() === "asc")
                    }
                >
                    {t("dnsBlockListLastUpdated")}
                    <ArrowUpDown className="ml-2 h-4 w-4" />
                </Button>
            ),
            cell: ({ row }) => (
                <Timestamp value={row.original.updatedAt} unit="s" />
            )
        },
        {
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const list = row.original;
                return (
                    <div className="flex items-center gap-2 justify-end">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" className="h-8 w-8 p-0">
                                    <span className="sr-only">
                                        {t("openMenu")}
                                    </span>
                                    <MoreHorizontal className="h-4 w-4" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                    onClick={() => {
                                        setSelected(list);
                                        setIsDeleteOpen(true);
                                    }}
                                >
                                    <span className="text-red-500">
                                        {t("delete")}
                                    </span>
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <Link
                            href={`/${orgId}/settings/dns-lists/${list.dnsBlockListId}`}
                        >
                            <Button variant="outline">
                                {t("edit")}
                                <ArrowRight className="ml-2 w-4 h-4" />
                            </Button>
                        </Link>
                    </div>
                );
            }
        }
    ];

    return (
        <>
            {selected && (
                <ConfirmDeleteDialog
                    open={isDeleteOpen}
                    setOpen={(val) => {
                        setIsDeleteOpen(val);
                        if (!val) setSelected(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>
                                {t("dnsBlockListDeleteQuestion", {
                                    name: selected.name
                                })}
                            </p>
                            <p>{t("dnsBlockListDeleteWarning")}</p>
                        </div>
                    }
                    buttonText={t("dnsBlockListDeleteButton")}
                    onConfirm={async () => deleteList(selected)}
                    string={selected.name}
                    title={t("dnsBlockListDeleteButton")}
                />
            )}

            <DataTable
                columns={columns}
                data={lists}
                persistPageSize="dns-block-lists-table"
                title={t("sidebarDnsBlocking")}
                searchPlaceholder={t("dnsBlockListsSearch")}
                searchColumn="name"
                addButtonText={t("dnsBlockListAdd")}
                onAdd={() =>
                    startNavigation(() =>
                        router.push(`/${orgId}/settings/dns-lists/create`)
                    )
                }
                onRefresh={() => startRefresh(() => router.refresh())}
                isRefreshing={isRefreshing}
                enableColumnVisibility={true}
                columnVisibility={{ showBlockPage: false }}
                stickyLeftColumn="name"
                stickyRightColumn="actions"
            />
        </>
    );
}

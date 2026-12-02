"use client";

import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import CreateAiAppListCredenza from "@app/components/CreateAiAppListCredenza";
import { Timestamp } from "@app/components/Timestamp";
import { Badge } from "@app/components/ui/badge";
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
import { getAiApp } from "@app/lib/aiAppCatalog";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type { AiAppListSummary } from "@server/routers/aiGovernance/types";
import { ArrowRight, ArrowUpDown, MoreHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

type AiAppListsTableProps = {
    orgId: string;
    lists: AiAppListSummary[];
};

export default function AiAppListsTable({
    orgId,
    lists
}: AiAppListsTableProps) {
    const router = useRouter();
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const [selected, setSelected] = useState<AiAppListSummary | null>(null);
    const [isDeleteOpen, setIsDeleteOpen] = useState(false);
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const [isRefreshing, startRefresh] = useTransition();

    async function deleteList(list: AiAppListSummary) {
        try {
            await api.delete(`/org/${orgId}/ai-app-list/${list.aiAppListId}`);
            toast({
                title: t("success"),
                description: t("aiAppListDeleted")
            });
            setIsDeleteOpen(false);
            setSelected(null);
            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("aiAppListErrorDelete"),
                description: formatAxiosError(e)
            });
        }
    }

    const columns: ExtendedColumnDef<AiAppListSummary>[] = [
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
            accessorKey: "mode",
            friendlyName: t("aiAppListMode"),
            header: () => <span className="p-3">{t("aiAppListMode")}</span>,
            cell: ({ row }) =>
                row.original.mode === "regulate" ? (
                    <Badge variant="secondary">
                        {t("aiAppListModeRegulate")}
                    </Badge>
                ) : (
                    <Badge variant="red">{t("aiAppListModeBlock")}</Badge>
                )
        },
        {
            accessorKey: "apps",
            friendlyName: t("aiAppListApps"),
            header: () => <span className="p-3">{t("aiAppListApps")}</span>,
            cell: ({ row }) => {
                const names = row.original.apps.map(
                    (id) => getAiApp(id)?.name ?? id
                );
                if (names.length === 0) return "-";
                return (
                    <span
                        className="block max-w-80 truncate"
                        title={names.join(", ")}
                    >
                        {names.join(", ")}
                    </span>
                );
            }
        },
        {
            id: "guardrails",
            friendlyName: t("aiAppListGuardrails"),
            header: () => (
                <span className="p-3">{t("aiAppListGuardrails")}</span>
            ),
            cell: ({ row }) => {
                const list = row.original;
                if (list.mode === "block") return "-";
                const parts: string[] = [];
                if (list.secretsEnabled) parts.push(t("aiSecretsDetection"));
                if (list.piiDetectorCount > 0) {
                    parts.push(
                        t("aiAppListPiiCount", { count: list.piiDetectorCount })
                    );
                }
                if (list.regexRuleCount > 0) {
                    parts.push(
                        t("aiAppListRuleCount", { count: list.regexRuleCount })
                    );
                }
                return parts.length > 0 ? parts.join(", ") : t("none");
            }
        },
        {
            accessorKey: "routing",
            friendlyName: t("aiAppListRouting"),
            header: () => <span className="p-3">{t("aiAppListRouting")}</span>,
            cell: ({ row }) => {
                const list = row.original;
                if (list.mode === "block") return "-";
                return list.routing === "gateway"
                    ? t("aiAppListRoutingGatewayNamed", {
                          name: list.gatewayName ?? "-"
                      })
                    : t("aiAppListRoutingDevice");
            }
        },
        {
            accessorKey: "roleCount",
            friendlyName: t("roles"),
            header: () => <span className="p-3">{t("roles")}</span>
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
                            href={`/${orgId}/settings/ai-app-lists/${list.aiAppListId}`}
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
                                {t("aiAppListDeleteQuestion", {
                                    name: selected.name
                                })}
                            </p>
                            <p>{t("aiAppListDeleteWarning")}</p>
                        </div>
                    }
                    buttonText={t("aiAppListDeleteButton")}
                    onConfirm={async () => deleteList(selected)}
                    string={selected.name}
                    title={t("aiAppListDeleteButton")}
                />
            )}

            <CreateAiAppListCredenza
                orgId={orgId}
                open={isCreateOpen}
                setOpen={setIsCreateOpen}
            />

            <DataTable
                columns={columns}
                data={lists}
                persistPageSize="ai-app-lists-table"
                title={t("sidebarAiAppLists")}
                searchPlaceholder={t("aiAppListsSearch")}
                searchColumn="name"
                addButtonText={t("aiAppListAdd")}
                onAdd={() => setIsCreateOpen(true)}
                onRefresh={() => startRefresh(() => router.refresh())}
                isRefreshing={isRefreshing}
                enableColumnVisibility={true}
                stickyLeftColumn="name"
                stickyRightColumn="actions"
            />
        </>
    );
}

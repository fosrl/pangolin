"use client";

import { ColumnDef } from "@tanstack/react-table";
import { ExtendedColumnDef } from "@app/components/ui/data-table";
import { ExitNodesDataTable } from "@app/components/ExitNodesDataTable";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import { Button } from "@app/components/ui/button";
import { ArrowRight, ArrowUpDown, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import ActionMenuItems from "@app/components/ActionMenuItems";
import { useRemoteExitNodeActions } from "@app/hooks/useRemoteExitNodeActions";
import { toast } from "@app/hooks/useToast";
import { useTranslations } from "next-intl";
import { Badge } from "@app/components/ui/badge";
import { InfoPopup } from "@app/components/ui/info-popup";

export type RemoteExitNodeRow = {
    id: string;
    exitNodeId: number | null;
    name: string;
    address: string;
    endpoint: string;
    orgId: string;
    type: string | null;
    online: boolean;
    dateCreated: string;
    version?: string;
    updateAvailable?: boolean;
};

type ExitNodesTableProps = {
    remoteExitNodes: RemoteExitNodeRow[];
    orgId: string;
};

export default function ExitNodesTable({
    remoteExitNodes,
    orgId
}: ExitNodesTableProps) {
    const router = useRouter();

    const [rows, setRows] = useState<RemoteExitNodeRow[]>(remoteExitNodes);
    const [isRefreshing, setIsRefreshing] = useState(false);

    const t = useTranslations();

    const { getActions, dialogs: nodeActionDialogs } = useRemoteExitNodeActions(
        {
            onDeleted: (id) =>
                setRows((prev) => prev.filter((row) => row.id !== id))
        }
    );

    useEffect(() => {
        setRows(remoteExitNodes);
    }, [remoteExitNodes]);

    const refreshData = async () => {
        console.log("Data refreshed");
        setIsRefreshing(true);
        try {
            await new Promise((resolve) => setTimeout(resolve, 200));
            router.refresh();
        } catch (error) {
            toast({
                title: t("error"),
                description: t("refreshError"),
                variant: "destructive"
            });
        } finally {
            setIsRefreshing(false);
        }
    };

    const columns: ExtendedColumnDef<RemoteExitNodeRow>[] = [
        {
            accessorKey: "name",
            friendlyName: t("name"),
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        {t("name")}
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            accessorKey: "online",
            friendlyName: t("status"),
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        {t("status")}
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            },
            cell: ({ row }) => {
                const originalRow = row.original;
                if (originalRow.online) {
                    return (
                        <span className="flex items-center space-x-2">
                            <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                            <span>{t("online")}</span>
                        </span>
                    );
                } else {
                    return (
                        <span className="flex items-center space-x-2">
                            <div className="w-2 h-2 bg-neutral-500 rounded-full"></div>
                            <span>{t("offline")}</span>
                        </span>
                    );
                }
            }
        },
        {
            accessorKey: "type",
            friendlyName: t("connectionType"),
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        {t("connectionType")}
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            },
            cell: ({ row }) => {
                const originalRow = row.original;
                return (
                    <Badge variant="secondary">
                        {originalRow.type === "remoteExitNode"
                            ? "Remote Exit Node"
                            : originalRow.type}
                    </Badge>
                );
            }
        },
        {
            accessorKey: "address",
            friendlyName: "Address",
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        Address
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            accessorKey: "endpoint",
            friendlyName: "Endpoint",
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        Endpoint
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            accessorKey: "version",
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        Version
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            },
            cell: ({ row }) => {
                const originalRow = row.original;
                return (
                    <div className="flex items-center space-x-1">
                        {originalRow.version ? (
                            <Badge variant="secondary">
                                {"v" + originalRow.version}
                            </Badge>
                        ) : (
                            "-"
                        )}
                        {originalRow.updateAvailable && (
                            <InfoPopup
                                info={t("pangolinNodeUpdateAvailableInfo")}
                            />
                        )}
                    </div>
                );
            }
        },
        {
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const nodeRow = row.original;
                const remoteExitNodeId = nodeRow.id;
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
                                    actions={getActions(
                                        {
                                            id: remoteExitNodeId,
                                            name: nodeRow.name,
                                            orgId: nodeRow.orgId
                                        },
                                        { includeViewSettings: true }
                                    )}
                                />
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <Link
                            href={`/${nodeRow.orgId}/settings/remote-exit-nodes/${remoteExitNodeId}`}
                        >
                            <Button variant={"outline"}>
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
            {nodeActionDialogs}

            <ExitNodesDataTable
                columns={columns}
                data={rows}
                createRemoteExitNode={() =>
                    router.push(`/${orgId}/settings/remote-exit-nodes/create`)
                }
                onRefresh={refreshData}
                isRefreshing={isRefreshing}
                columnVisibility={{
                    type: false,
                    address: false
                }}
                enableColumnVisibility={true}
            />
        </>
    );
}

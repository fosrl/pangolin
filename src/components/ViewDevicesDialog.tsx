"use client";

import { Timestamp } from "@app/components/Timestamp";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    Credenza,
    CredenzaBody,
    CredenzaClose,
    CredenzaContent,
    CredenzaDescription,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import { useTranslations } from "next-intl";
import { createApiClient } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { formatAxiosError } from "@app/lib/api";
import { ListUserOlmsResponse } from "@server/routers/olm";
import { ResponseT } from "@server/types/Response";
import { DataTable, ExtendedColumnDef } from "@app/components/ui/data-table";
import { Badge } from "@app/components/ui/badge";
import {
    ArrowDown01Icon,
    ArrowUp10Icon,
    ChevronsUpDownIcon,
    Loader2,
    MoreHorizontal
} from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import {
    DeviceAgentBadge,
    DeviceBlockedBadge,
    DeviceOnlineStatus
} from "@app/components/DeviceStatusCells";
import {
    DeviceFingerprintDetails,
    DevicePlatformIcon
} from "@app/components/DeviceFingerprint";
import { useUserContext } from "@app/hooks/useUserContext";

type ViewDevicesDialogProps = {
    open: boolean;
    setOpen: (val: boolean) => void;
};

type Device = ListUserOlmsResponse["olms"][number];

// Matches the sortable headers on the org devices table
function SortableHeader({
    label,
    sorted,
    onClick
}: {
    label: string;
    sorted: false | "asc" | "desc";
    onClick: () => void;
}) {
    const Icon =
        sorted === "asc"
            ? ArrowDown01Icon
            : sorted === "desc"
              ? ArrowUp10Icon
              : ChevronsUpDownIcon;
    return (
        <Button variant="ghost" onClick={onClick}>
            {label}
            <Icon className="ml-2 h-4 w-4" />
        </Button>
    );
}

export default function ViewDevicesDialog({
    open,
    setOpen
}: ViewDevicesDialogProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { user } = useUserContext();

    const [devices, setDevices] = useState<Device[]>([]);
    const [loading, setLoading] = useState(false);

    const fetchDevices = async () => {
        setLoading(true);
        try {
            const res = await api.get<ResponseT<ListUserOlmsResponse>>(
                `/user/${user?.userId}/olms`
            );
            if (res.data.success && res.data.data) {
                setDevices(res.data.data.olms);
            }
        } catch (error: any) {
            console.error("Error fetching devices:", error);
            toast({
                variant: "destructive",
                title: t("errorLoadingDevices") || "Error loading devices",
                description: formatAxiosError(
                    error,
                    t("failedToLoadDevices") || "Failed to load devices"
                )
            });
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (open) {
            fetchDevices();
        }
    }, [open]);

    const archiveDevice = async (olmId: string) => {
        try {
            await api.post(`/user/${user?.userId}/olm/${olmId}/archive`);
            toast({
                title: t("deviceArchived") || "Device archived",
                description:
                    t("deviceArchivedDescription") ||
                    "The device has been successfully archived."
            });
            // Update the device's archived status in the local state
            setDevices(
                devices.map((d) =>
                    d.olmId === olmId ? { ...d, archived: true } : d
                )
            );
        } catch (error: any) {
            console.error("Error archiving device:", error);
            toast({
                variant: "destructive",
                title: t("errorArchivingDevice"),
                description: formatAxiosError(error, t("failedToArchiveDevice"))
            });
        }
    };

    const unarchiveDevice = async (olmId: string) => {
        try {
            await api.post(`/user/${user?.userId}/olm/${olmId}/unarchive`);
            toast({
                title: t("deviceUnarchived") || "Device unarchived",
                description:
                    t("deviceUnarchivedDescription") ||
                    "The device has been successfully unarchived."
            });
            // Update the device's archived status in the local state
            setDevices(
                devices.map((d) =>
                    d.olmId === olmId ? { ...d, archived: false } : d
                )
            );
        } catch (error: any) {
            console.error("Error unarchiving device:", error);
            toast({
                variant: "destructive",
                title:
                    t("errorUnarchivingDevice") || "Error unarchiving device",
                description: formatAxiosError(
                    error,
                    t("failedToUnarchiveDevice") || "Failed to unarchive device"
                )
            });
        }
    };

    const setBlocked = async (olmId: string, blocked: boolean) => {
        try {
            await api.post(
                `/user/${user?.userId}/olm/${olmId}/${blocked ? "block" : "unblock"}`
            );
            toast({
                title: blocked ? t("deviceBlocked") : t("deviceUnblocked"),
                description: blocked
                    ? t("deviceBlockedFromProfileDescription")
                    : t("deviceUnblockedDescription")
            });
            setDevices((prev) =>
                prev.map((d) => (d.olmId === olmId ? { ...d, blocked } : d))
            );
        } catch (error: any) {
            toast({
                variant: "destructive",
                title: blocked
                    ? t("errorBlockingDevice")
                    : t("errorUnblockingDevice"),
                description: formatAxiosError(
                    error,
                    blocked
                        ? t("errorBlockingDevice")
                        : t("errorUnblockingDevice")
                )
            });
        }
    };

    const columns: ExtendedColumnDef<Device>[] = useMemo(
        () => [
            {
                id: "name",
                enableHiding: false,
                friendlyName: t("name"),
                accessorFn: (device) => device.name || t("unnamedDevice"),
                header: () => <span className="px-3">{t("name")}</span>,
                cell: ({ row }) => {
                    const device = row.original;
                    return (
                        <div className="flex items-center gap-2">
                            <DevicePlatformIcon
                                platform={device.fingerprint?.platform}
                            />
                            <span>{device.name || t("unnamedDevice")}</span>
                            {device.archived && (
                                <Badge variant="secondary">
                                    {t("archived")}
                                </Badge>
                            )}
                            <DeviceBlockedBadge blocked={device.blocked} />
                        </div>
                    );
                }
            },
            {
                accessorKey: "online",
                friendlyName: t("status"),
                enableGlobalFilter: false,
                header: () => <span className="px-3">{t("status")}</span>,
                cell: ({ row }) => (
                    <DeviceOnlineStatus online={row.original.online} />
                )
            },
            {
                accessorKey: "agent",
                friendlyName: t("agent"),
                enableGlobalFilter: false,
                header: () => <span className="px-3">{t("agent")}</span>,
                cell: ({ row }) => (
                    <DeviceAgentBadge
                        agent={row.original.agent}
                        agentVersion={row.original.agentVersion}
                        olmVersion={row.original.version}
                    />
                )
            },
            {
                accessorKey: "dateCreated",
                friendlyName: t("dateCreated"),
                enableGlobalFilter: false,
                header: () => <span className="px-3">{t("dateCreated")}</span>,
                cell: ({ row }) => (
                    <Timestamp value={row.original.dateCreated} />
                )
            },
            {
                id: "firstSeen",
                friendlyName: t("firstSeen"),
                enableGlobalFilter: false,
                accessorFn: (device) => device.firstSeen ?? 0,
                header: ({ column }) => (
                    <SortableHeader
                        label={t("firstSeen")}
                        sorted={column.getIsSorted()}
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    />
                ),
                cell: ({ row }) => {
                    const firstSeen = row.original.firstSeen;
                    if (!firstSeen) return "-";
                    return <Timestamp value={firstSeen} unit="s" />;
                }
            },
            {
                id: "lastSeen",
                friendlyName: t("lastSeen"),
                enableGlobalFilter: false,
                accessorFn: (device) => device.lastSeen ?? 0,
                header: ({ column }) => (
                    <SortableHeader
                        label={t("lastSeen")}
                        sorted={column.getIsSorted()}
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    />
                ),
                cell: ({ row }) => {
                    const lastSeen = row.original.lastSeen;
                    if (!lastSeen) return "-";
                    return <Timestamp value={lastSeen} unit="s" />;
                }
            },
            {
                id: "actions",
                enableHiding: false,
                enableGlobalFilter: false,
                header: () => null,
                cell: ({ row }) => {
                    const device = row.original;
                    return (
                        <div className="flex justify-end">
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        className="h-8 w-8 p-0"
                                    >
                                        <span className="sr-only">
                                            {t("openMenu")}
                                        </span>
                                        <MoreHorizontal className="h-4 w-4" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                        onClick={() =>
                                            device.archived
                                                ? unarchiveDevice(device.olmId)
                                                : archiveDevice(device.olmId)
                                        }
                                    >
                                        {device.archived
                                            ? t("actionUnarchiveDevice")
                                            : t("actionArchiveDevice")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onClick={() =>
                                            setBlocked(
                                                device.olmId,
                                                !device.blocked
                                            )
                                        }
                                    >
                                        {device.blocked
                                            ? t("actionUnblockDevice")
                                            : t("actionBlockDevice")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    );
                }
            }
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [t, devices]
    );

    function reset() {
        setDevices([]);
    }

    return (
        <>
            <Credenza
                open={open}
                onOpenChange={(val) => {
                    setOpen(val);
                    if (!val) {
                        reset();
                    }
                }}
            >
                <CredenzaContent className="max-w-4xl">
                    <CredenzaHeader>
                        <CredenzaTitle>
                            {t("viewDevices") || "View Devices"}
                        </CredenzaTitle>
                        <CredenzaDescription>
                            {t("viewDevicesDescription") ||
                                "Manage your connected devices"}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        {loading ? (
                            <div className="flex items-center justify-center py-8">
                                <Loader2 className="h-6 w-6 animate-spin" />
                            </div>
                        ) : (
                            <DataTable
                                columns={columns}
                                data={devices}
                                searchPlaceholder={t("viewDevicesSearch")}
                                stickyRightColumn="actions"
                                enableColumnVisibility
                                persistColumnVisibility="view-devices"
                                columnVisibility={{
                                    firstSeen: false,
                                    lastSeen: false
                                }}
                                getRowId={(device) => device.olmId}
                                renderExpandedRow={(device) => (
                                    <DeviceFingerprintDetails
                                        fingerprint={device.fingerprint}
                                        gridClassName="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3"
                                    />
                                )}
                                filters={[
                                    {
                                        id: "status",
                                        label: t("status"),
                                        multiSelect: true,
                                        displayMode: "calculated",
                                        options: [
                                            {
                                                id: "active",
                                                label: t("active"),
                                                value: "active"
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
                                        ],
                                        defaultValues: ["active"],
                                        filterFn: (device: Device, selected) =>
                                            (selected.includes("active") &&
                                                !device.archived &&
                                                !device.blocked) ||
                                            (selected.includes("archived") &&
                                                device.archived) ||
                                            (selected.includes("blocked") &&
                                                device.blocked)
                                    }
                                ]}
                            />
                        )}
                    </CredenzaBody>
                    <CredenzaFooter>
                        <CredenzaClose asChild>
                            <Button variant="outline">
                                {t("close") || "Close"}
                            </Button>
                        </CredenzaClose>
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </>
    );
}

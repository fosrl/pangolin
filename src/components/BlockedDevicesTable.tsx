"use client";

import {
    DeviceFingerprintDetails,
    DevicePlatformIcon
} from "@app/components/DeviceFingerprint";
import {
    DeviceAgentBadge,
    DeviceOnlineStatus
} from "@app/components/DeviceStatusCells";
import { Timestamp } from "@app/components/Timestamp";
import { OverflowLabelsPopover } from "@app/components/UserRoleBadges";
import { DataTable, ExtendedColumnDef } from "@app/components/ui/data-table";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import {
    POSTURE_KEYS,
    type TestDevicePostureResponse
} from "@server/lib/devicePostureChecks";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

type Device = TestDevicePostureResponse["devices"][number];

/** The devices a posture policy would block, and what each one fails. */
export function BlockedDevicesTable({ devices }: { devices: Device[] }) {
    const t = useTranslations();

    const columns: ExtendedColumnDef<Device>[] = useMemo(() => {
        function checkLabel(id: Device["failedChecks"][number]): string {
            const key = POSTURE_KEYS.find((k) => k === id);
            if (key) return t(key);
            return id === "osVersion" ? t("osVersion") : t("devicePostureOs");
        }

        return [
            {
                accessorKey: "name",
                enableHiding: false,
                friendlyName: t("name"),
                header: () => <span className="px-3">{t("name")}</span>,
                cell: ({ row }) => (
                    <div className="flex items-center gap-2">
                        <DevicePlatformIcon
                            platform={row.original.fingerprint.platform}
                        />
                        <span>{row.original.name}</span>
                    </div>
                )
            },
            {
                id: "user",
                friendlyName: t("user"),
                accessorFn: (device) =>
                    getUserDisplayName({
                        email: device.userEmail,
                        username: device.username
                    }) || "-",
                header: () => <span className="px-3">{t("user")}</span>
            },
            {
                id: "failedChecks",
                friendlyName: t("devicePostureFailedChecks"),
                accessorFn: (device) =>
                    device.failedChecks.map(checkLabel).join(", "),
                header: () => (
                    <span className="px-3">
                        {t("devicePostureFailedChecks")}
                    </span>
                ),
                cell: ({ row }) => {
                    const [first, ...rest] =
                        row.original.failedChecks.map(checkLabel);
                    return (
                        <div className="flex items-center gap-2">
                            <span>{first}</span>
                            {rest.length > 0 && (
                                <OverflowLabelsPopover labels={rest} />
                            )}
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
                        olmVersion={row.original.olmVersion}
                    />
                )
            },
            {
                accessorKey: "lastSeen",
                friendlyName: t("lastSeen"),
                enableGlobalFilter: false,
                header: () => <span className="px-3">{t("lastSeen")}</span>,
                cell: ({ row }) => (
                    <Timestamp value={row.original.lastSeen} unit="s" />
                )
            }
        ];
    }, [t]);

    return (
        <DataTable
            columns={columns}
            data={devices}
            searchPlaceholder={t("viewDevicesSearch")}
            enableColumnVisibility
            persistColumnVisibility="blocked-devices"
            columnVisibility={{ agent: false }}
            getRowId={(device) => String(device.clientId)}
            renderExpandedRow={(device) => (
                <DeviceFingerprintDetails
                    fingerprint={device.fingerprint}
                    gridClassName="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3"
                />
            )}
        />
    );
}

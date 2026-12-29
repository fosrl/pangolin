"use client";

import { Timestamp } from "@app/components/Timestamp";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { useClientContext } from "@app/hooks/useClientContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { useTranslations } from "next-intl";
import { build } from "@server/build";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Button } from "@app/components/ui/button";
import ActionBanner from "@app/components/ActionBanner";
import { DeviceHistory } from "@app/components/DeviceHistory";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { toast } from "@app/hooks/useToast";
import { useRouter } from "next/navigation";
import { useState, useEffect, useTransition } from "react";
import {
    Check,
    Ban,
    Shield,
    ShieldOff,
    Clock,
    CheckCircle2,
    XCircle
} from "lucide-react";
import { useParams } from "next/navigation";
import { FaApple, FaWindows, FaLinux } from "react-icons/fa";
import { SiAndroid } from "react-icons/si";
import { tierMatrix } from "@server/lib/billing/tierMatrix";

function formatPlatform(platform: string | null | undefined): string {
    if (!platform) return "-";
    const platformMap: Record<string, string> = {
        macos: "macOS",
        windows: "Windows",
        linux: "Linux",
        ios: "iOS",
        android: "Android",
        unknown: "Unknown"
    };
    return platformMap[platform.toLowerCase()] || platform;
}

function getPlatformIcon(platform: string | null | undefined) {
    if (!platform) return null;
    const normalizedPlatform = platform.toLowerCase();
    switch (normalizedPlatform) {
        case "macos":
        case "ios":
            return <FaApple className="h-4 w-4" />;
        case "windows":
            return <FaWindows className="h-4 w-4" />;
        case "linux":
            return <FaLinux className="h-4 w-4" />;
        case "android":
            return <SiAndroid className="h-4 w-4" />;
        default:
            return null;
    }
}

type FieldConfig = {
    show: boolean;
    labelKey: string;
};

function getPlatformFieldConfig(
    platform: string | null | undefined
): Record<string, FieldConfig> {
    const normalizedPlatform = platform?.toLowerCase() || "unknown";

    const configs: Record<string, Record<string, FieldConfig>> = {
        macos: {
            osVersion: { show: true, labelKey: "macosVersion" },
            kernelVersion: { show: false, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" },
            serialNumber: { show: true, labelKey: "serialNumber" },
            username: { show: true, labelKey: "username" },
            hostname: { show: true, labelKey: "hostname" }
        },
        windows: {
            osVersion: { show: true, labelKey: "windowsVersion" },
            kernelVersion: { show: true, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" },
            serialNumber: { show: true, labelKey: "serialNumber" },
            username: { show: true, labelKey: "username" },
            hostname: { show: true, labelKey: "hostname" }
        },
        linux: {
            osVersion: { show: true, labelKey: "osVersion" },
            kernelVersion: { show: true, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" },
            serialNumber: { show: true, labelKey: "serialNumber" },
            username: { show: true, labelKey: "username" },
            hostname: { show: true, labelKey: "hostname" }
        },
        ios: {
            osVersion: { show: true, labelKey: "iosVersion" },
            kernelVersion: { show: false, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" }
        },
        android: {
            osVersion: { show: true, labelKey: "androidVersion" },
            kernelVersion: { show: true, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" }
        },
        unknown: {
            osVersion: { show: true, labelKey: "osVersion" },
            kernelVersion: { show: true, labelKey: "kernelVersion" },
            arch: { show: true, labelKey: "architecture" },
            deviceModel: { show: true, labelKey: "deviceModel" },
            serialNumber: { show: true, labelKey: "serialNumber" },
            username: { show: true, labelKey: "username" },
            hostname: { show: true, labelKey: "hostname" }
        }
    };

    return configs[normalizedPlatform] || configs.unknown;
}

export default function GeneralPage() {
    const { client, updateClient } = useClientContext();
    const { isPaidUser } = usePaidStatus();
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const router = useRouter();
    const params = useParams();
    const orgId = params.orgId as string;
    const [approvalId, setApprovalId] = useState<number | null>(null);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [, startTransition] = useTransition();
    const [cacheCheck, setCacheCheck] = useState<null | {
        consistent: boolean;
        missingSiteResourceIds: number[];
        extraSiteResourceIds: number[];
        missingSiteIds: number[];
        extraSiteIds: number[];
        expectedSiteResourceIds: number[];
        actualSiteResourceIds: number[];
        expectedSiteIds: number[];
        actualSiteIds: number[];
    }>(null);
    const [isCheckingCache, setIsCheckingCache] = useState(false);
    const [isRebuildingCache, setIsRebuildingCache] = useState(false);

    // get "imp" from local storage to determine if we should show the verify button (imp = "1" means show)
    const showVerifyButton =
        typeof window !== "undefined" && localStorage.getItem("imp") === "1";

    const handleRebuildCache = async () => {
        if (!client.clientId) return;
        setIsRebuildingCache(true);
        try {
            await api.post(
                `/client/${client.clientId}/rebuild-associations-cache`
            );
            // Re-verify after rebuild so the result refreshes
            const res = await api.get(
                `/client/${client.clientId}/verify-associations-cache`
            );
            setCacheCheck(res.data.data);
            toast({
                title: "Cache rebuilt",
                description: "Association cache rebuilt successfully."
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: "Rebuild failed",
                description: formatAxiosError(e, "Failed to rebuild cache")
            });
        } finally {
            setIsRebuildingCache(false);
        }
    };

    const handleVerifyCache = async () => {
        if (!client.clientId) return;
        setIsCheckingCache(true);
        try {
            const res = await api.get(
                `/client/${client.clientId}/verify-associations-cache`
            );
            setCacheCheck(res.data.data);
        } catch (e) {
            toast({
                variant: "destructive",
                title: "Cache check failed",
                description: formatAxiosError(e, "Failed to verify cache")
            });
        } finally {
            setIsCheckingCache(false);
        }
    };
    const { env } = useEnvContext();

    const showApprovalFeatures =
        build !== "oss" && isPaidUser(tierMatrix.deviceApprovals);

    // Fetch approval ID for this client if pending
    useEffect(() => {
        if (
            showApprovalFeatures &&
            client.approvalState === "pending" &&
            client.clientId
        ) {
            api.get(`/org/${orgId}/approvals?approvalState=pending`)
                .then((res) => {
                    const approval = res.data.data.approvals.find(
                        (a: any) => a.clientId === client.clientId
                    );
                    if (approval) {
                        setApprovalId(approval.approvalId);
                    }
                })
                .catch(() => {
                    // Silently fail - approval might not exist
                });
        }
    }, [
        showApprovalFeatures,
        client.approvalState,
        client.clientId,
        orgId,
        api
    ]);

    const handleApprove = async () => {
        if (!approvalId) return;
        setIsRefreshing(true);
        try {
            await api.put(`/org/${orgId}/approvals/${approvalId}`, {
                decision: "approved"
            });
            // Optimistically update the client context
            updateClient({ approvalState: "approved" });
            toast({
                title: t("accessApprovalUpdated"),
                description: t("accessApprovalApprovedDescription")
            });
            startTransition(() => {
                router.refresh();
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("accessApprovalErrorUpdate"),
                description: formatAxiosError(
                    e,
                    t("accessApprovalErrorUpdateDescription")
                )
            });
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleDeny = async () => {
        if (!approvalId) return;
        setIsRefreshing(true);
        try {
            await api.put(`/org/${orgId}/approvals/${approvalId}`, {
                decision: "denied"
            });
            // Optimistically update the client context
            updateClient({ approvalState: "denied", blocked: true });
            toast({
                title: t("accessApprovalUpdated"),
                description: t("accessApprovalDeniedDescription")
            });
            startTransition(() => {
                router.refresh();
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("accessApprovalErrorUpdate"),
                description: formatAxiosError(
                    e,
                    t("accessApprovalErrorUpdateDescription")
                )
            });
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleBlock = async () => {
        if (!client.clientId) return;
        setIsRefreshing(true);
        try {
            await api.post(`/client/${client.clientId}/block`);
            // Optimistically update the client context
            updateClient({ blocked: true, approvalState: "denied" });
            toast({
                title: t("blockClient"),
                description: t("blockClientMessage")
            });
            startTransition(() => {
                router.refresh();
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("error"),
                description: formatAxiosError(e, t("error"))
            });
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleUnblock = async () => {
        if (!client.clientId) return;
        setIsRefreshing(true);
        try {
            await api.post(`/client/${client.clientId}/unblock`);
            // Optimistically update the client context
            updateClient({ blocked: false, approvalState: null });
            toast({
                title: t("unblockClient"),
                description: t("unblockClientDescription")
            });
            startTransition(() => {
                router.refresh();
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("error"),
                description: formatAxiosError(e, t("error"))
            });
        } finally {
            setIsRefreshing(false);
        }
    };

    return (
        <SettingsContainer>
            {/* Pending Approval Banner */}
            {showApprovalFeatures && client.approvalState === "pending" && (
                <ActionBanner
                    variant="warning"
                    title={t("pendingApproval")}
                    titleIcon={<Clock className="w-5 h-5" />}
                    description={t("devicePendingApprovalBannerDescription")}
                    actions={
                        <>
                            <Button
                                onClick={handleApprove}
                                disabled={isRefreshing || !approvalId}
                                loading={isRefreshing}
                                variant="outline"
                                className="gap-2"
                            >
                                <Check className="size-4" />
                                {t("approve")}
                            </Button>
                            <Button
                                onClick={handleDeny}
                                disabled={isRefreshing || !approvalId}
                                loading={isRefreshing}
                                variant="outline"
                                className="gap-2"
                            >
                                <Ban className="size-4" />
                                {t("deny")}
                            </Button>
                        </>
                    }
                />
            )}

            {/* Blocked Device Banner */}
            {client.blocked && client.approvalState !== "pending" && (
                <ActionBanner
                    variant="destructive"
                    title={t("blocked")}
                    titleIcon={<Shield className="w-5 h-5" />}
                    description={t("deviceBlockedDescription")}
                    actions={
                        <Button
                            onClick={handleUnblock}
                            disabled={isRefreshing}
                            loading={isRefreshing}
                            variant="outline"
                            className="gap-2"
                        >
                            <ShieldOff className="size-4" />
                            {t("unblock")}
                        </Button>
                    }
                />
            )}

            {client.olmBlocked && (
                <ActionBanner
                    variant="destructive"
                    title={t("blockedByUser")}
                    titleIcon={<Shield className="w-5 h-5" />}
                    description={t("deviceBlockedByUserDescription")}
                />
            )}

            {/* Device Information Section */}
            {client.fingerprint && (
                <SettingsSection>
                    <SettingsSectionHeader>
                        <SettingsSectionTitle>
                            {t("deviceInformation")}
                        </SettingsSectionTitle>
                        <SettingsSectionDescription>
                            {t("deviceInformationDescription")}
                        </SettingsSectionDescription>
                    </SettingsSectionHeader>

                    <SettingsSectionBody>
                        {client.fingerprint &&
                            (() => {
                                const platform = client.fingerprint.platform;
                                const fieldConfig =
                                    getPlatformFieldConfig(platform);

                                return (
                                    <InfoSections cols={3} size="sm">
                                        {platform && (
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("platform")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <div className="flex items-center gap-2">
                                                        {getPlatformIcon(
                                                            platform
                                                        )}
                                                        <span>
                                                            {formatPlatform(
                                                                platform
                                                            )}
                                                        </span>
                                                    </div>
                                                </InfoSectionContent>
                                            </InfoSection>
                                        )}

                                        {client.fingerprint.osVersion &&
                                            fieldConfig.osVersion?.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t(
                                                            fieldConfig
                                                                .osVersion
                                                                ?.labelKey ||
                                                                "osVersion"
                                                        )}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .osVersion
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.kernelVersion &&
                                            fieldConfig.kernelVersion?.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("kernelVersion")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .kernelVersion
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.arch &&
                                            fieldConfig.arch.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("architecture")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .arch
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.deviceModel &&
                                            fieldConfig.deviceModel?.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("deviceModel")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .deviceModel
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.serialNumber &&
                                            fieldConfig.serialNumber.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("serialNumber")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .serialNumber
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.username &&
                                            fieldConfig.username?.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("username")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .username
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.hostname &&
                                            fieldConfig.hostname?.show && (
                                                <InfoSection>
                                                    <InfoSectionTitle>
                                                        {t("hostname")}
                                                    </InfoSectionTitle>
                                                    <InfoSectionContent>
                                                        {
                                                            client.fingerprint
                                                                .hostname
                                                        }
                                                    </InfoSectionContent>
                                                </InfoSection>
                                            )}

                                        {client.fingerprint.firstSeen && (
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("firstSeen")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <Timestamp
                                                        value={
                                                            client.fingerprint
                                                                .firstSeen
                                                        }
                                                        unit="s"
                                                    />
                                                </InfoSectionContent>
                                            </InfoSection>
                                        )}

                                        {client.fingerprint.lastSeen && (
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("lastSeen")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <Timestamp
                                                        value={
                                                            client.fingerprint
                                                                .lastSeen
                                                        }
                                                        unit="s"
                                                    />
                                                </InfoSectionContent>
                                            </InfoSection>
                                        )}
                                    </InfoSections>
                                );
                            })()}
                    </SettingsSectionBody>
                </SettingsSection>
            )}

            {/* on the Device Posture tab otherwise */}
            {env.flags.disableEnterpriseFeatures && (
                <DeviceHistory clientId={client.clientId} />
            )}

            {showVerifyButton && (
                <div className="mt-8 flex flex-col gap-2 items-start opacity-30 hover:opacity-100 transition-opacity">
                    <button
                        type="button"
                        onClick={handleVerifyCache}
                        disabled={isCheckingCache}
                        className="text-xs text-muted-foreground underline disabled:opacity-50"
                        title="Verify the client's site association cache against current permissions (read-only)"
                    >
                        {isCheckingCache
                            ? "Checking cache…"
                            : "Verify association cache"}
                    </button>
                    {cacheCheck && (
                        <div
                            className={
                                "text-xs rounded border px-2 py-1 " +
                                (cacheCheck.consistent
                                    ? "border-green-600 text-green-700"
                                    : "border-red-600 text-red-700")
                            }
                        >
                            {cacheCheck.consistent ? (
                                <span className="flex items-center gap-1">
                                    <CheckCircle2 className="h-3 w-3" />
                                    Cache is consistent
                                </span>
                            ) : (
                                <div className="space-y-2">
                                    <div className="flex items-center gap-1 font-semibold">
                                        <XCircle className="h-3 w-3" />
                                        Cache is INCONSISTENT
                                    </div>
                                    <div>
                                        Missing site resources: [
                                        {cacheCheck.missingSiteResourceIds.join(
                                            ", "
                                        )}
                                        ]
                                    </div>
                                    <div>
                                        Extra site resources: [
                                        {cacheCheck.extraSiteResourceIds.join(
                                            ", "
                                        )}
                                        ]
                                    </div>
                                    <div>
                                        Missing sites: [
                                        {cacheCheck.missingSiteIds.join(", ")}]
                                    </div>
                                    <div>
                                        Extra sites: [
                                        {cacheCheck.extraSiteIds.join(", ")}]
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleRebuildCache}
                                        disabled={isRebuildingCache}
                                        className="mt-1 text-xs underline font-semibold disabled:opacity-50"
                                    >
                                        {isRebuildingCache
                                            ? "Rebuilding…"
                                            : "Rebuild cache now"}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
        </SettingsContainer>
    );
}

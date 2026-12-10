"use client";

import { formatPlatform } from "@app/lib/formatDeviceFingerprint";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa";
import { SiAndroid } from "react-icons/si";

export type DeviceFingerprintInfo = {
    platform: string | null;
    osVersion: string | null;
    kernelVersion: string | null;
    arch: string | null;
    deviceModel: string | null;
    serialNumber: string | null;
    username: string | null;
    hostname: string | null;
};

export function DevicePlatformIcon({
    platform
}: {
    platform: string | null | undefined;
}) {
    switch (platform?.toLowerCase()) {
        case "macos":
        case "ios":
            return <FaApple className="h-4 w-4 shrink-0" />;
        case "windows":
            return <FaWindows className="h-4 w-4 shrink-0" />;
        case "linux":
            return <FaLinux className="h-4 w-4 shrink-0" />;
        case "android":
            return <SiAndroid className="h-4 w-4 shrink-0" />;
        default:
            return null;
    }
}

function DetailItem({
    label,
    children
}: {
    label: string;
    children: ReactNode;
}) {
    return (
        <div className="min-w-0">
            <div className="font-medium">{label}</div>
            <div className="mt-1 text-muted-foreground break-all">
                {children}
            </div>
        </div>
    );
}

type DeviceFingerprintDetailsProps = {
    fingerprint: DeviceFingerprintInfo | null | undefined;
    /** Grid classes; defaults to four columns on large screens. */
    gridClassName?: string;
};

export function DeviceFingerprintDetails({
    fingerprint,
    gridClassName = "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
}: DeviceFingerprintDetailsProps) {
    const t = useTranslations();

    if (!fingerprint) {
        return (
            <div className="space-y-4 text-xs whitespace-normal">
                <p className="text-muted-foreground">
                    {t("deviceInformationNotAvailable")}
                </p>
            </div>
        );
    }

    const normalizedPlatform = fingerprint.platform?.toLowerCase() || "unknown";
    const isMobile =
        normalizedPlatform === "ios" || normalizedPlatform === "android";

    return (
        <div className="space-y-4 text-xs whitespace-normal">
            <div className={gridClassName}>
                {fingerprint.platform && (
                    <DetailItem label={t("platform")}>
                        {formatPlatform(fingerprint.platform)}
                    </DetailItem>
                )}
                {fingerprint.deviceModel && (
                    <DetailItem label={t("deviceModel")}>
                        {fingerprint.deviceModel}
                    </DetailItem>
                )}
                {fingerprint.osVersion && (
                    <DetailItem label={t("osVersion")}>
                        {fingerprint.osVersion}
                    </DetailItem>
                )}
                {fingerprint.arch && (
                    <DetailItem label={t("architecture")}>
                        {fingerprint.arch}
                    </DetailItem>
                )}
                {!isMobile && fingerprint.hostname && (
                    <DetailItem label={t("hostname")}>
                        {fingerprint.hostname}
                    </DetailItem>
                )}
                {!isMobile && fingerprint.username && (
                    <DetailItem label={t("username")}>
                        {fingerprint.username}
                    </DetailItem>
                )}
                {!isMobile && fingerprint.serialNumber && (
                    <DetailItem label={t("serialNumber")}>
                        <span className="font-mono">
                            {fingerprint.serialNumber}
                        </span>
                    </DetailItem>
                )}
            </div>
        </div>
    );
}

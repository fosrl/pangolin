"use client";

import { Badge } from "@app/components/ui/badge";
import { InfoPopup } from "@app/components/ui/info-popup";
import {
    productUpdatesQueries,
    type LatestVersionResponse
} from "@app/lib/queries";
import { useQuery } from "@tanstack/react-query";
import { CircleSlash } from "lucide-react";
import { useTranslations } from "next-intl";
import semver from "semver";

export function DeviceOnlineStatus({ online }: { online: boolean }) {
    const t = useTranslations();

    return (
        <span className="flex items-center space-x-2">
            <div
                className={`w-2 h-2 rounded-full ${online ? "bg-green-500" : "bg-neutral-500"}`}
            ></div>
            <span>{online ? t("connected") : t("disconnected")}</span>
        </span>
    );
}

const agentVersionMap: Record<string, keyof LatestVersionResponse> = {
    "Pangolin Windows": "windows",
    "Pangolin Android": "android",
    "Pangolin iOS": "ios",
    "Pangolin iPadOS": "ios",
    "Pangolin macOS": "mac",
    "Pangolin CLI": "cli",
    "Olm CLI": "olm"
};

type DeviceAgentBadgeProps = {
    agent: string | null | undefined;
    agentVersion: string | null | undefined;
    olmVersion: string | null | undefined;
};

export function DeviceAgentBadge({
    agent,
    agentVersion,
    olmVersion
}: DeviceAgentBadgeProps) {
    const t = useTranslations();
    const { data } = useQuery(productUpdatesQueries.latestVersion(true));
    const latestPlatformVersions = data?.data;

    // agentVersion was added after olmVersion, and older olm clients report
    // the app version in olmVersion, so fall back to it for rows that have
    // not re-registered yet.
    const displayedVersion = agentVersion ?? olmVersion;

    let updateAvailable = false;

    if (displayedVersion && agent && latestPlatformVersions) {
        const platform = agentVersionMap[agent];

        if (platform && platform in latestPlatformVersions) {
            const latestAgentVersion = latestPlatformVersions[platform];

            updateAvailable = Boolean(
                semver.valid(displayedVersion) &&
                semver.lt(displayedVersion, latestAgentVersion.latestVersion)
            );
        }
    }

    return (
        <div className="flex items-center space-x-1">
            {agent && displayedVersion ? (
                <Badge variant="secondary">
                    {agent + " v" + displayedVersion}
                </Badge>
            ) : (
                "-"
            )}

            {updateAvailable && <InfoPopup info={t("updateAvailableInfo")} />}
        </div>
    );
}

type DeviceBlockedBadgeProps = {
    blocked?: boolean;
    blockedByUser?: boolean;
};

export function DeviceBlockedBadge({
    blocked,
    blockedByUser
}: DeviceBlockedBadgeProps) {
    const t = useTranslations();

    if (!blocked && !blockedByUser) {
        return null;
    }

    return (
        <Badge variant="destructive" className="flex items-center gap-1">
            <CircleSlash className="h-3 w-3" />
            {blocked ? t("blocked") : t("blockedByUser")}
        </Badge>
    );
}

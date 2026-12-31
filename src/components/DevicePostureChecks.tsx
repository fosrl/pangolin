"use client";

import { DevicePostureStatus } from "@app/components/DeviceStatusCells";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { Button } from "@app/components/ui/button";
import { formatMinOsVersion } from "@app/lib/osVersions";
import {
    POSTURE_KEYS,
    POSTURE_PLATFORMS
} from "@server/lib/devicePostureChecks";
import type { GetClientResponse } from "@server/routers/client";
import { CheckCircle2, CircleHelp, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";

type Checks = NonNullable<GetClientResponse["postureChecks"]>;
type CheckStatus = Checks[number]["status"];

/** A device's security posture, with the org's requirements noted inline. */
export function DevicePostureChecks({
    orgId,
    client
}: {
    orgId: string;
    client: Pick<
        GetClientResponse,
        "posture" | "postureChecks" | "postureStatus" | "fingerprint"
    >;
}) {
    const t = useTranslations();
    const { posture, postureStatus, fingerprint } = client;
    const checks = client.postureChecks ?? [];
    const enforced = checks.length > 0;
    const osCheck = checks.find((c) => c.id === "platform");
    const versionCheck = checks.find((c) => c.id === "osVersion");
    const platform = POSTURE_PLATFORMS.find(
        (p) => p === fingerprint?.platform?.toLowerCase()
    );

    const items: ReactNode[] = [];

    // only worth a row when the operating system itself is the problem
    if (osCheck && osCheck.status !== "pass") {
        items.push(
            <Item
                key="platform"
                title={t("devicePostureOs")}
                icon={<StatusIcon status={osCheck.status} />}
                value={
                    osCheck.status === "fail"
                        ? t("devicePostureOsNotAllowed")
                        : t("devicePostureNotReported")
                }
            />
        );
    }
    if (versionCheck?.required) {
        items.push(
            <Item
                key="osVersion"
                title={t("osVersion")}
                icon={<StatusIcon status={versionCheck.status} />}
                value={fingerprint?.osVersion || t("devicePostureNotReported")}
                note={t("devicePostureRequiresVersion", {
                    version: platform
                        ? formatMinOsVersion(platform, versionCheck.required)
                        : versionCheck.required
                })}
            />
        );
    }
    for (const key of POSTURE_KEYS) {
        const value = posture?.[key];
        if (value === null || value === undefined) continue;
        const check = checks.find((c) => c.id === key);
        items.push(
            <Item
                key={key}
                title={t(key)}
                icon={
                    // "-" is a value hidden without a license
                    value === "-" ? null : (
                        <StatusIcon
                            status={value ? "pass" : "fail"}
                            // off but not required isn't a problem
                            muted={enforced && !check && !value}
                        />
                    )
                }
                value={
                    value === "-" ? value : value ? t("enabled") : t("disabled")
                }
                note={check && t("devicePostureRequired")}
            />
        );
    }

    return (
        <div className="space-y-6">
            {items.length > 0 ? (
                <InfoSections cols={3} size="sm">
                    {items}
                </InfoSections>
            ) : (
                <div className="text-muted-foreground">{t("noData")}</div>
            )}
            {/* null for machine clients, which are exempt */}
            {postureStatus && (
                <div className="flex flex-col gap-2">
                    <SettingsSubsectionHeader>
                        <SettingsSubsectionTitle>
                            {t("devicePostureOrgPolicy")}
                        </SettingsSubsectionTitle>
                        <SettingsSubsectionDescription>
                            {t("devicePostureOrgPolicyDescription")}
                        </SettingsSubsectionDescription>
                    </SettingsSubsectionHeader>
                    <InfoSections cols={2} size="sm">
                        <InfoSection>
                            <InfoSectionTitle>{t("status")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {postureStatus === "none"
                                    ? t("disabled")
                                    : t("enabled")}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("devicePosture")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                <DevicePostureStatus status={postureStatus} />
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                    <div className="pt-2">
                        <Button variant="outline" size="sm" asChild>
                            <Link
                                href={`/${orgId}/settings/general/device-posture`}
                            >
                                {t("devicePostureViewPolicy")}
                            </Link>
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}

function StatusIcon({
    status,
    muted = false
}: {
    status: CheckStatus;
    muted?: boolean;
}) {
    if (status === "pass") {
        return <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />;
    }
    if (status === "unknown") {
        return (
            <CircleHelp className="h-4 w-4 shrink-0 text-muted-foreground" />
        );
    }
    return (
        <XCircle
            className={`h-4 w-4 shrink-0 ${muted ? "text-muted-foreground" : "text-red-600"}`}
        />
    );
}

function Item({
    title,
    icon,
    value,
    note
}: {
    title: string;
    icon: ReactNode;
    value: string;
    /** what the org requires, if anything */
    note?: string;
}) {
    return (
        <InfoSection>
            <InfoSectionTitle>{title}</InfoSectionTitle>
            <InfoSectionContent>
                <div className="flex items-center gap-2">
                    {icon}
                    <span>{value}</span>
                    {note && (
                        <span className="text-xs text-muted-foreground">
                            {note}
                        </span>
                    )}
                </div>
            </InfoSectionContent>
        </InfoSection>
    );
}

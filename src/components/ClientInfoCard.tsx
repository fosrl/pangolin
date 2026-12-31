"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { useClientContext } from "@app/hooks/useClientContext";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import IdpTypeBadge from "@app/components/IdpTypeBadge";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import { useTranslations } from "next-intl";
import {
    productUpdatesQueries,
    type LatestVersionResponse
} from "@app/lib/queries";
import { useQuery } from "@tanstack/react-query";
import semver from "semver";
import { InfoPopup } from "@app/components/ui/info-popup";
import { DevicePostureStatus } from "@app/components/DeviceStatusCells";
import { useEnvContext } from "@app/hooks/useEnvContext";
import ClientActionButtons from "@app/components/ClientActionButtons";
import { InfoCardActionsLayout } from "@app/components/EntityActions";

type ClientInfoCardProps = {};

const agentVersionMap: Record<string, string> = {
    "Pangolin Windows": "windows",
    "Pangolin Android": "android",
    "Pangolin iOS": "ios",
    "Pangolin iPadOS": "ios",
    "Pangolin macOS": "mac",
    "Pangolin CLI": "cli",
    "Olm CLI": "olm"
};

export default function SiteInfoCard({}: ClientInfoCardProps) {
    const { client, updateClient } = useClientContext();
    const t = useTranslations();
    const { env } = useEnvContext();
    // null for machine clients
    const postureStatus = env.flags.disableEnterpriseFeatures
        ? null
        : client.postureStatus;

    const userDisplayName = getUserDisplayName({
        email: client.userEmail,
        name: client.userName,
        username: client.userUsername
    });

    const data = useQuery(productUpdatesQueries.latestVersion(true));
    const latestPlatformVersions = data.data?.data;

    // agentVersion was added after olmVersion, and older olm clients report
    // the app version in olmVersion, so fall back to it for clients that have
    // not re-registered yet.
    const agentVersion = client.agentVersion ?? client.olmVersion;

    let updateAvailable = false;
    if (client.agent && agentVersion && latestPlatformVersions) {
        const agent = agentVersionMap[
            client.agent
        ] as keyof LatestVersionResponse;

        if (agent in latestPlatformVersions) {
            const latestAgentVersion = latestPlatformVersions[agent];

            updateAvailable = Boolean(
                semver.valid(agentVersion) &&
                semver.lt(agentVersion, latestAgentVersion.latestVersion)
            );
        }
    }

    const cols =
        2 +
        (userDisplayName ? 1 : 0) +
        (client.agent && agentVersion ? 1 : 0) +
        (postureStatus ? 1 : 0);

    return (
        <Alert>
            <AlertDescription>
                <InfoCardActionsLayout actions={<ClientActionButtons />}>
                    <InfoSections cols={cols}>
                        <InfoSection>
                            <InfoSectionTitle>{t("name")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {client.name}
                            </InfoSectionContent>
                        </InfoSection>
                        {client.agent && agentVersion ? (
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("agent")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    <div className="flex items-center gap-2">
                                        <span>
                                            {client.agent + " v" + agentVersion}
                                        </span>
                                        {updateAvailable && (
                                            <InfoPopup
                                                info={t("updateAvailableInfo")}
                                            />
                                        )}
                                    </div>
                                </InfoSectionContent>
                            </InfoSection>
                        ) : null}
                        {userDisplayName ? (
                            <InfoSection>
                                <InfoSectionTitle>{t("user")}</InfoSectionTitle>
                                <InfoSectionContent>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span>{userDisplayName}</span>
                                        {(client.userType ?? "internal") !==
                                            "internal" && (
                                            <IdpTypeBadge
                                                type={client.userType ?? "oidc"}
                                                name={
                                                    client.idpName?.trim()
                                                        ? client.idpName
                                                        : t("idpNameInternal")
                                                }
                                                variant={
                                                    client.idpVariant ??
                                                    undefined
                                                }
                                            />
                                        )}
                                    </div>
                                </InfoSectionContent>
                            </InfoSection>
                        ) : null}
                        <InfoSection>
                            <InfoSectionTitle>{t("status")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {client.online ? (
                                    <div className="flex items-center space-x-2">
                                        <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                                        <span>{t("connected")}</span>
                                    </div>
                                ) : (
                                    <div className="flex items-center space-x-2">
                                        <div className="w-2 h-2 bg-neutral-500 rounded-full"></div>
                                        <span>{t("disconnected")}</span>
                                    </div>
                                )}
                            </InfoSectionContent>
                        </InfoSection>
                        {postureStatus ? (
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("devicePosture")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    <DevicePostureStatus
                                        status={postureStatus}
                                    />
                                </InfoSectionContent>
                            </InfoSection>
                        ) : null}
                    </InfoSections>
                </InfoCardActionsLayout>
            </AlertDescription>
        </Alert>
    );
}

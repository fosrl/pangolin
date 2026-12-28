"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { useSiteContext } from "@app/hooks/useSiteContext";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { useTranslations } from "next-intl";
import { countryCodeToFlagEmoji } from "@app/lib/countryCodeToFlagEmoji";
import SiteActionButtons from "@app/components/SiteActionButtons";
import { InfoCardActionsLayout } from "@app/components/EntityActions";

type SiteInfoCardProps = {};

function formatPublicEndpoint(endpoint: string) {
    return endpoint.includes(":")
        ? endpoint.substring(0, endpoint.lastIndexOf(":"))
        : endpoint;
}

export default function SiteInfoCard({}: SiteInfoCardProps) {
    const { site } = useSiteContext();
    const t = useTranslations();

    const withActions = (sections: React.ReactNode) => (
        <Alert>
            <AlertDescription>
                <InfoCardActionsLayout actions={<SiteActionButtons />}>
                    {sections}
                </InfoCardActionsLayout>
            </AlertDescription>
        </Alert>
    );

    const identifierSection = (
        <InfoSection>
            <InfoSectionTitle>{t("identifier")}</InfoSectionTitle>
            <InfoSectionContent>{site.niceId}</InfoSectionContent>
        </InfoSection>
    );

    const statusSection = (
        <InfoSection>
            <InfoSectionTitle>{t("status")}</InfoSectionTitle>
            <InfoSectionContent>
                {site.online ? (
                    <div className="flex items-center space-x-2">
                        <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                        <span>{t("online")}</span>
                    </div>
                ) : (
                    <div className="flex items-center space-x-2">
                        <div className="w-2 h-2 bg-neutral-500 rounded-full"></div>
                        <span>{t("offline")}</span>
                    </div>
                )}
            </InfoSectionContent>
        </InfoSection>
    );

    const endpointSection = site.endpoint ? (
        <InfoSection>
            <InfoSectionTitle>{t("publicIpEndpoint")}</InfoSectionTitle>
            <InfoSectionContent>
                {formatPublicEndpoint(site.endpoint)}&nbsp;
                <span>
                    {site.countryCode &&
                        countryCodeToFlagEmoji(site.countryCode)}
                </span>
            </InfoSectionContent>
        </InfoSection>
    ) : null;

    if (site.type === "newt") {
        // agent and agentVersion were added after newtVersion, so a
        // site still running an older Newt reports only newtVersion.
        // Without these fallbacks the badge renders with no label and
        // no version at all.
        const agentLabel = site.agent == "cli" ? "Pangolin CLI" : "Newt";
        const agentVersion = site.agentVersion ?? site.newtVersion;
        // The agent fields stay empty until the site checks in for the
        // first time, so hide the agent until then.
        const hasAgent = Boolean(site.agent || site.newtVersion);
        const cols = 2 + (hasAgent ? 1 : 0) + (site.endpoint ? 1 : 0);
        return withActions(
            <InfoSections cols={cols}>
                {statusSection}
                <InfoSection>
                    <InfoSectionTitle>{t("connectionType")}</InfoSectionTitle>
                    <InfoSectionContent>{t("pangolinSite")}</InfoSectionContent>
                </InfoSection>
                {hasAgent && (
                    <InfoSection>
                        <InfoSectionTitle>{t("agent")}</InfoSectionTitle>
                        <InfoSectionContent>
                            <div className="flex items-center space-x-1">
                                <span>{agentLabel}</span>
                                {agentVersion && <span>v{agentVersion}</span>}
                            </div>
                        </InfoSectionContent>
                    </InfoSection>
                )}
                {endpointSection}
            </InfoSections>
        );
    }

    if (site.type === "wireguard") {
        return withActions(
            <InfoSections cols={site.endpoint ? 4 : 3}>
                {identifierSection}
                {statusSection}
                <InfoSection>
                    <InfoSectionTitle>{t("connectionType")}</InfoSectionTitle>
                    <InfoSectionContent>WireGuard</InfoSectionContent>
                </InfoSection>
                {endpointSection}
            </InfoSections>
        );
    }

    if (site.type === "local") {
        return withActions(
            <InfoSections cols={site.endpoint ? 3 : 2}>
                {identifierSection}
                <InfoSection>
                    <InfoSectionTitle>{t("connectionType")}</InfoSectionTitle>
                    <InfoSectionContent>{t("local")}</InfoSectionContent>
                </InfoSection>
                {endpointSection}
            </InfoSections>
        );
    }

    return withActions(
        <InfoSections cols={site.endpoint ? 3 : 2}>
            {identifierSection}
            <InfoSection>
                <InfoSectionTitle>{t("connectionType")}</InfoSectionTitle>
                <InfoSectionContent>{t("unknown")}</InfoSectionContent>
            </InfoSection>
            {endpointSection}
        </InfoSections>
    );
}

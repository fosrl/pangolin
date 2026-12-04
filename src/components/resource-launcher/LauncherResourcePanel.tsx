"use client";

import { AiClientConfigSection } from "@app/components/ai-client-config/AiClientConfigSection";
import { AiConfigBlocks } from "@app/components/ai-client-config/AiConfigBlocks";
import CopyTextBox from "@app/components/CopyTextBox";
import CopyToClipboard from "@app/components/CopyToClipboard";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { PrivateResourceInfoSections } from "@app/components/PrivateResourceInfoBox";
import { LauncherInferenceApiKeysSection } from "@app/components/resource-launcher/LauncherInferenceApiKeysSection";
import { LauncherInferenceModelsSection } from "@app/components/resource-launcher/LauncherInferenceModelsSection";
import {
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import {
    SidePanel,
    SidePanelBody,
    SidePanelContent,
    SidePanelFooter,
    SidePanelHeader,
    SidePanelTitle
} from "@app/components/SidePanel";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { Button } from "@app/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    TableContainer
} from "@app/components/ui/table";
import { useMyVirtualApiKeySecret } from "@app/hooks/useMyVirtualApiKeySecret";
import type { AiClientModel, AiConfigBlock } from "@app/lib/aiClientConfig";
import { cn } from "@app/lib/cn";
import {
    derivePublicAuthState,
    formatPublicResourceType
} from "@app/lib/launcherResourceDetails";
import { getLauncherResourceAdminHref } from "@app/lib/launcherResourceAdminHref";
import { isSafeUrlForLink } from "@app/lib/launcherResourceAccess";
import { launcherQueries } from "@app/lib/queries";
import type {
    LauncherResource,
    LauncherSiteInfo
} from "@server/routers/launcher/types";
import type { GetResourceAuthInfoResponse } from "@server/routers/resource/getResourceAuthInfo";
import type { GetResourceResponse } from "@server/routers/resource/getResource";
import type { GetSiteResourceResponse } from "@server/routers/siteResource/getSiteResource";
import { useQuery } from "@tanstack/react-query";
import {
    AlertCircle,
    CheckCircle2,
    ChevronsUpDown,
    Clock,
    ExternalLink,
    Loader2,
    MoreHorizontal,
    ShieldCheck,
    ShieldOff,
    XCircle
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useMemo, useState } from "react";

type LauncherResourcePanelProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    resource: LauncherResource | null;
    orgId: string;
    isAdmin: boolean;
    onFilterBySite: (site: LauncherSiteInfo) => void;
};

type LauncherResourceDetailResult =
    | {
          resourceType: "public";
          data: GetResourceResponse;
          authInfo: GetResourceAuthInfoResponse;
      }
    | { resourceType: "site"; data: GetSiteResourceResponse };

function AccessMethodContent({
    accessDisplay,
    accessCopyValue,
    accessUrl
}: {
    accessDisplay: string;
    accessCopyValue: string;
    accessUrl?: string | null;
}) {
    if (!accessDisplay) {
        return <span>-</span>;
    }

    const href = accessUrl ?? undefined;
    const canLink = Boolean(href && isSafeUrlForLink(href));

    if (canLink && href) {
        return (
            <CopyToClipboard
                text={href}
                displayText={accessDisplay}
                isLink={true}
                className="text-base"
            />
        );
    }

    return (
        <CopyToClipboard
            text={accessCopyValue || accessDisplay}
            displayText={accessDisplay}
            isLink={false}
            className="text-base"
        />
    );
}

function HealthStatusDisplay({
    health
}: {
    health: string | null | undefined;
}) {
    const t = useTranslations();
    const status = health ?? "unknown";

    if (status === "healthy") {
        return (
            <div className="flex items-center space-x-2">
                <CheckCircle2 className="size-4 shrink-0 text-green-500" />
                <span>{t("resourcesTableHealthy")}</span>
            </div>
        );
    }

    if (status === "degraded") {
        return (
            <div className="flex items-center space-x-2">
                <CheckCircle2 className="size-4 shrink-0 text-yellow-500" />
                <span>{t("resourcesTableDegraded")}</span>
            </div>
        );
    }

    if (status === "unhealthy") {
        return (
            <div className="flex items-center space-x-2">
                <XCircle className="size-4 shrink-0 text-destructive" />
                <span>{t("resourcesTableUnhealthy")}</span>
            </div>
        );
    }

    return (
        <div className="flex items-center space-x-2">
            <Clock className="size-4 shrink-0 text-muted-foreground" />
            <span>{t("resourcesTableUnknown")}</span>
        </div>
    );
}

const PUBLIC_AUTH_METHODS_MODES = ["http", "ssh", "rdp", "vnc"];
const PUBLIC_AUTH_BADGE_MODES = [...PUBLIC_AUTH_METHODS_MODES, "inference"];

type SitesSortKey = "name" | "status";
type SitesSortOrder = "asc" | "desc";

function siteStatusSortValue(site: LauncherSiteInfo): number {
    if (site.type !== "newt" && site.type !== "wireguard") {
        return -1;
    }
    if (typeof site.online !== "boolean") {
        return -1;
    }
    return site.online ? 1 : 0;
}

function SiteStatusCell({ site }: { site: LauncherSiteInfo }) {
    const t = useTranslations();

    if (site.type !== "newt" && site.type !== "wireguard") {
        return <span>-</span>;
    }

    if (typeof site.online !== "boolean") {
        return <span>-</span>;
    }

    return (
        <span className="flex items-center gap-2">
            <span
                className={cn(
                    "size-2 shrink-0 rounded-full",
                    site.online ? "bg-green-500" : "bg-neutral-500"
                )}
            />
            <span>{site.online ? t("online") : t("offline")}</span>
        </span>
    );
}

function LauncherResourceSitesSection({
    orgId,
    sites,
    isAdmin,
    onFilterBySite
}: {
    orgId: string;
    sites: LauncherSiteInfo[];
    isAdmin: boolean;
    onFilterBySite: (site: LauncherSiteInfo) => void;
}) {
    const t = useTranslations();
    const [sortKey, setSortKey] = useState<SitesSortKey>("name");
    const [sortOrder, setSortOrder] = useState<SitesSortOrder>("asc");

    if (sites.length === 0) {
        return null;
    }

    function toggleSort(key: SitesSortKey) {
        if (sortKey === key) {
            setSortOrder((order) => (order === "asc" ? "desc" : "asc"));
            return;
        }
        setSortKey(key);
        setSortOrder("asc");
    }

    const sortedSites = [...sites].sort((a, b) => {
        const cmp =
            sortKey === "name"
                ? a.name.localeCompare(b.name, undefined, {
                      sensitivity: "base"
                  })
                : siteStatusSortValue(a) - siteStatusSortValue(b);
        return sortOrder === "desc" ? -cmp : cmp;
    });

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>{t("sites")}</SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("resourceLauncherSitesDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <TableContainer className="overflow-x-auto overflow-y-hidden">
                    <Table sticky>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="whitespace-nowrap">
                                    <Button
                                        variant="ghost"
                                        className="h-8 px-3"
                                        onClick={() => toggleSort("name")}
                                    >
                                        {t("name")}
                                        <ChevronsUpDown className="ml-2 size-4" />
                                    </Button>
                                </TableHead>
                                <TableHead className="whitespace-nowrap">
                                    <Button
                                        variant="ghost"
                                        className="h-8 px-3"
                                        onClick={() => toggleSort("status")}
                                    >
                                        {t("status")}
                                        <ChevronsUpDown className="ml-2 size-4" />
                                    </Button>
                                </TableHead>
                                <TableHead
                                    className={cn(
                                        "whitespace-nowrap text-right",
                                        "sticky right-0 z-10 w-auto min-w-fit"
                                    )}
                                >
                                    <span className="sr-only">
                                        {t("actions")}
                                    </span>
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {sortedSites.map((site) => (
                                <TableRow key={site.siteId}>
                                    <TableCell className="whitespace-nowrap">
                                        {site.name}
                                    </TableCell>
                                    <TableCell className="whitespace-nowrap">
                                        <SiteStatusCell site={site} />
                                    </TableCell>
                                    <TableCell
                                        className={cn(
                                            "whitespace-nowrap text-right",
                                            "sticky right-0 z-10 w-auto min-w-fit bg-card"
                                        )}
                                    >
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
                                                {isAdmin ? (
                                                    <DropdownMenuItem asChild>
                                                        <Link
                                                            href={`/${orgId}/settings/sites/${site.niceId}`}
                                                        >
                                                            {t(
                                                                "resourceLauncherViewSiteAsAdmin"
                                                            )}
                                                        </Link>
                                                    </DropdownMenuItem>
                                                ) : null}
                                                <DropdownMenuItem
                                                    onClick={() =>
                                                        onFilterBySite(site)
                                                    }
                                                >
                                                    {t(
                                                        "resourceLauncherFilterBySite"
                                                    )}
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </TableContainer>
            </SettingsSectionBody>
        </SettingsSection>
    );
}

function LauncherPrivateSshCommandSection({
    alias,
    niceId,
    pamMode
}: {
    alias?: string | null;
    niceId: string;
    pamMode?: string | null;
}) {
    const t = useTranslations();
    const trimmedAlias = alias?.trim() || null;
    const hasDistinctAlias = Boolean(trimmedAlias && trimmedAlias !== niceId);
    const useUserPrefix = pamMode !== "push";

    function formatSshTarget(target: string) {
        return useUserPrefix ? `user@${target}` : target;
    }

    const blocks: AiConfigBlock[] = hasDistinctAlias
        ? [
              {
                  id: "alias",
                  label: t("editInternalResourceDialogAlias"),
                  displayText: `pangolin ssh ${formatSshTarget(trimmedAlias!)}`
              },
              {
                  id: "niceId",
                  label: t("identifier"),
                  displayText: `pangolin ssh ${formatSshTarget(niceId)}`
              }
          ]
        : [
              {
                  id: "niceId",
                  label: t("identifier"),
                  displayText: `pangolin ssh ${formatSshTarget(niceId)}`
              }
          ];

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("resourceLauncherSshCommand")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("resourceLauncherSshCommandDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                {hasDistinctAlias ? (
                    <AiConfigBlocks blocks={blocks} relation="options" />
                ) : (
                    <CopyTextBox text={blocks[0].displayText} />
                )}
            </SettingsSectionBody>
        </SettingsSection>
    );
}

function AuthMethodStatusDisplay({ enabled }: { enabled: boolean }) {
    const t = useTranslations();

    return (
        <div className="flex items-center gap-2">
            {enabled ? (
                <CheckCircle2 className="size-4 text-green-600" />
            ) : (
                <XCircle className="size-4 text-red-600" />
            )}
            <span>{enabled ? t("enabled") : t("disabled")}</span>
        </div>
    );
}

function PublicResourceAuthMethods({
    authInfo
}: {
    authInfo: GetResourceAuthInfoResponse;
}) {
    const t = useTranslations();

    const authMethods = [
        {
            key: "sso",
            title: t("policyAuthSsoTitle"),
            enabled: authInfo.sso
        },
        {
            key: "password",
            title: t("policyAuthPasscodeTitle"),
            enabled: authInfo.password
        },
        {
            key: "pincode",
            title: t("policyAuthPincodeTitle"),
            enabled: authInfo.pincode
        },
        {
            key: "whitelist",
            title: t("policyAuthEmailTitle"),
            enabled: authInfo.whitelist
        },
        {
            key: "headerAuth",
            title: t("policyAuthHeaderAuthTitle"),
            enabled: authInfo.headerAuth
        }
    ];

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("authentication")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("resourceLauncherAuthMethodsDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <InfoSections cols={authMethods.length} layout="panel">
                    {authMethods.map((method) => (
                        <InfoSection key={method.key}>
                            <InfoSectionTitle>{method.title}</InfoSectionTitle>
                            <InfoSectionContent>
                                <AuthMethodStatusDisplay
                                    enabled={method.enabled}
                                />
                            </InfoSectionContent>
                        </InfoSection>
                    ))}
                </InfoSections>
            </SettingsSectionBody>
        </SettingsSection>
    );
}

/**
 * The resource's allowed models in the shape the AI client configs take. Uses
 * the same query as the "Available models" section, so it adds no request.
 */
function useLauncherAiClientModels(
    orgId: string,
    params: Parameters<typeof launcherQueries.aiModels>[1]
): AiClientModel[] | undefined {
    const { data } = useQuery(launcherQueries.aiModels(orgId, params));
    return useMemo(
        () =>
            data?.models.map((model) => ({
                id: model.modelKey,
                name: model.name,
                capabilities: model.providerCapabilities
            })),
        [data]
    );
}

function PublicResourceDetails({
    orgId,
    launcherResource,
    resource,
    authInfo,
    isAdmin,
    onFilterBySite
}: {
    orgId: string;
    launcherResource: LauncherResource;
    resource: GetResourceResponse;
    authInfo: GetResourceAuthInfoResponse;
    isAdmin: boolean;
    onFilterBySite: (site: LauncherSiteInfo) => void;
}) {
    const t = useTranslations();
    const mode = resource.mode || "";
    const isInference = mode === "inference";
    const showAuthBadge = PUBLIC_AUTH_BADGE_MODES.includes(mode);
    const showAuthMethods = PUBLIC_AUTH_METHODS_MODES.includes(mode);
    const showHealth = !isInference;
    const authState = derivePublicAuthState(resource.mode, authInfo);
    const infoSectionCount = 2 + (showAuthBadge ? 1 : 0) + (showHealth ? 1 : 0);

    const { data: aiKeysData } = useQuery({
        ...launcherQueries.myVirtualApiKeys(orgId, resource.resourceGuid),
        enabled: isInference
    });
    const aiClientModels = useLauncherAiClientModels(
        orgId,
        isInference
            ? { resourceType: "public", resourceId: resource.resourceId }
            : null
    );
    const { getCopyText: getAiKeyCopyText } = useMyVirtualApiKeySecret(
        orgId,
        aiKeysData?.userKey.virtualApiKeyId ?? ""
    );

    return (
        <div className="space-y-4">
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("resourceLauncherResourceDetails")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("resourceLauncherResourceDetailsDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <InfoSections cols={infoSectionCount} layout="panel">
                        <InfoSection>
                            <InfoSectionTitle>{t("type")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {formatPublicResourceType(resource)}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>{t("access")}</InfoSectionTitle>
                            <InfoSectionContent>
                                <AccessMethodContent
                                    accessDisplay={
                                        launcherResource.accessDisplay
                                    }
                                    accessCopyValue={
                                        launcherResource.accessCopyValue
                                    }
                                    accessUrl={launcherResource.accessUrl}
                                />
                            </InfoSectionContent>
                        </InfoSection>
                        {showAuthBadge ? (
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("authentication")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    {authState === "protected" ? (
                                        <div className="flex items-center space-x-2">
                                            <ShieldCheck className="size-4 shrink-0 text-green-500" />
                                            <span>{t("protected")}</span>
                                        </div>
                                    ) : (
                                        <div className="flex items-center space-x-2">
                                            <ShieldOff className="size-4 shrink-0 text-yellow-500" />
                                            <span>{t("notProtected")}</span>
                                        </div>
                                    )}
                                </InfoSectionContent>
                            </InfoSection>
                        ) : null}
                        {showHealth ? (
                            <InfoSection>
                                <InfoSectionTitle>
                                    {t("health")}
                                </InfoSectionTitle>
                                <InfoSectionContent>
                                    <HealthStatusDisplay
                                        health={resource.health}
                                    />
                                </InfoSectionContent>
                            </InfoSection>
                        ) : null}
                    </InfoSections>
                </SettingsSectionBody>
            </SettingsSection>
            <LauncherResourceSitesSection
                orgId={orgId}
                sites={launcherResource.sites ?? []}
                isAdmin={isAdmin}
                onFilterBySite={onFilterBySite}
            />
            {showAuthMethods ? (
                <PublicResourceAuthMethods authInfo={authInfo} />
            ) : null}
            {isInference ? (
                <>
                    <LauncherInferenceModelsSection
                        orgId={orgId}
                        params={{
                            resourceType: "public",
                            resourceId: resource.resourceId
                        }}
                    />
                    <LauncherInferenceApiKeysSection
                        orgId={orgId}
                        resourceGuid={resource.resourceGuid}
                    />
                    {aiKeysData ? (
                        <AiClientConfigSection
                            endpoint={launcherResource.accessUrl ?? ""}
                            auth={{
                                mode: "keyed",
                                getKeyText: getAiKeyCopyText
                            }}
                            resourceNiceId={launcherResource.niceId}
                            models={aiClientModels}
                        />
                    ) : null}
                </>
            ) : null}
        </div>
    );
}

function PrivateResourceDetails({
    orgId,
    launcherResource,
    resource,
    isAdmin,
    onFilterBySite
}: {
    orgId: string;
    launcherResource: LauncherResource;
    resource: GetSiteResourceResponse;
    isAdmin: boolean;
    onFilterBySite: (site: LauncherSiteInfo) => void;
}) {
    const t = useTranslations();
    const isInference = resource.mode === "inference";
    const isSsh = resource.mode === "ssh";
    const isExitNode = resource.mode === "gateway";
    const aiClientModels = useLauncherAiClientModels(
        orgId,
        isInference
            ? { resourceType: "site", siteResourceId: resource.siteResourceId }
            : null
    );

    return (
        <div className="space-y-4">
            <Alert variant="default">
                <AlertCircle className="size-4" />
                <AlertTitle>
                    {t("resourceLauncherPrivateClientRequiredTitle")}
                </AlertTitle>
                <AlertDescription>
                    <span>
                        {t("resourceLauncherPrivateClientRequired")}{" "}
                        <a
                            href="https://pangolin.net/downloads"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                            {t("resourceLauncherDownloadClient")}
                            <ExternalLink className="size-3.5 shrink-0" />
                        </a>
                    </span>
                </AlertDescription>
            </Alert>

            {isExitNode ? (
                <Alert variant="default">
                    <AlertCircle className="size-4" />
                    <AlertTitle>
                        {t("resourceLauncherExitNodeTitle")}
                    </AlertTitle>
                    <AlertDescription>
                        {t("resourceLauncherExitNodeDescription")}
                    </AlertDescription>
                </Alert>
            ) : null}

            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("resourceLauncherResourceDetails")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("resourceLauncherResourceDetailsDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <PrivateResourceInfoSections
                        siteResource={resource}
                        access={{
                            accessDisplay: launcherResource.accessDisplay,
                            accessCopyValue: launcherResource.accessCopyValue,
                            accessUrl: launcherResource.accessUrl
                        }}
                        variant="panel"
                        accessClassName="text-base"
                    />
                </SettingsSectionBody>
            </SettingsSection>
            <LauncherResourceSitesSection
                orgId={orgId}
                sites={launcherResource.sites ?? []}
                isAdmin={isAdmin}
                onFilterBySite={onFilterBySite}
            />
            {isSsh ? (
                <LauncherPrivateSshCommandSection
                    alias={resource.alias}
                    niceId={resource.niceId}
                    pamMode={resource.pamMode}
                />
            ) : null}
            {isInference ? (
                <>
                    <LauncherInferenceModelsSection
                        orgId={orgId}
                        params={{
                            resourceType: "site",
                            siteResourceId: resource.siteResourceId
                        }}
                    />
                    <AiClientConfigSection
                        endpoint={launcherResource.accessUrl ?? ""}
                        auth={{ mode: "keyless" }}
                        resourceNiceId={launcherResource.niceId}
                        models={aiClientModels}
                    />
                </>
            ) : null}
        </div>
    );
}

function LauncherResourcePanelBody({
    orgId,
    resource,
    open,
    isAdmin,
    onFilterBySite
}: {
    orgId: string;
    resource: LauncherResource;
    open: boolean;
    isAdmin: boolean;
    onFilterBySite: (site: LauncherSiteInfo) => void;
}) {
    const t = useTranslations();
    const { data, isPending, isError } = useQuery({
        ...launcherQueries.resourceDetail(orgId, resource),
        enabled: open
    });

    if (isPending) {
        return (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
                <Loader2 className="size-6 animate-spin" />
            </div>
        );
    }

    if (isError || !data) {
        return (
            <p className="text-sm text-muted-foreground">
                {t("resourceLauncherFailedToLoadDetails")}
            </p>
        );
    }

    const detail = data as LauncherResourceDetailResult;

    if (detail.resourceType === "public") {
        return (
            <PublicResourceDetails
                orgId={orgId}
                launcherResource={resource}
                resource={detail.data}
                authInfo={detail.authInfo}
                isAdmin={isAdmin}
                onFilterBySite={onFilterBySite}
            />
        );
    }

    return (
        <PrivateResourceDetails
            orgId={orgId}
            launcherResource={resource}
            resource={detail.data}
            isAdmin={isAdmin}
            onFilterBySite={onFilterBySite}
        />
    );
}

export function LauncherResourcePanel({
    open,
    onOpenChange,
    resource,
    orgId,
    isAdmin,
    onFilterBySite
}: LauncherResourcePanelProps) {
    const t = useTranslations();

    return (
        <SidePanel open={open} onOpenChange={onOpenChange}>
            <SidePanelContent>
                <SidePanelHeader>
                    <SidePanelTitle>{resource?.name ?? ""}</SidePanelTitle>
                </SidePanelHeader>
                <SidePanelBody>
                    {resource ? (
                        <LauncherResourcePanelBody
                            orgId={orgId}
                            resource={resource}
                            open={open}
                            isAdmin={isAdmin}
                            onFilterBySite={onFilterBySite}
                        />
                    ) : null}
                </SidePanelBody>
                <SidePanelFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                    >
                        {t("close")}
                    </Button>
                    {isAdmin && resource ? (
                        <Button variant="outline" asChild>
                            <Link
                                href={getLauncherResourceAdminHref(
                                    orgId,
                                    resource
                                )}
                            >
                                {t("resourceLauncherViewAsAdmin")}
                            </Link>
                        </Button>
                    ) : null}
                </SidePanelFooter>
            </SidePanelContent>
        </SidePanel>
    );
}

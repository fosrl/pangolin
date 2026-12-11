"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import ExportBlueprintModal from "@app/components/ExportBlueprintModal";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type SiteActionTarget = {
    id: number;
    nice: string;
    name: string;
    orgId: string;
    type: string;
    /** Unknown on the site page; the "delete with resources" option needs it. */
    resourceCount?: number;
};

type UseSiteActionsOptions = {
    /** Called after a site is deleted. */
    onDeleted: () => void;
};

const MAX_RESOURCES_FOR_DELETE_WITH_RESOURCES = 250;

/**
 * Actions shared by the sites table row menu and the site page header.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useSiteActions({ onDeleted }: UseSiteActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const [restartingSite, setRestartingSite] =
        useState<SiteActionTarget | null>(null);
    const [deletingSite, setDeletingSite] = useState<{
        site: SiteActionTarget;
        withResources: boolean;
    } | null>(null);
    const [exportingSite, setExportingSite] = useState<SiteActionTarget | null>(
        null
    );

    async function restartSite(site: SiteActionTarget) {
        try {
            await api.post(`/site/${site.id}/restart`);
            toast({
                title: t("siteRestarted"),
                description: t("siteRestartedDescription")
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("siteErrorRestart"),
                description: formatAxiosError(
                    e,
                    t("siteErrorRestartDescription")
                )
            });
        } finally {
            setRestartingSite(null);
        }
    }

    async function deleteSite(site: SiteActionTarget, withResources: boolean) {
        try {
            await api.delete(`/site/${site.id}`, {
                params: { deleteResources: withResources }
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("siteErrorDelete"),
                description: formatAxiosError(e, t("siteErrorDelete"))
            });
            return;
        }
        setDeletingSite(null);
        onDeleted();
    }

    function getActions(
        site: SiteActionTarget,
        { includeViewSettings = false }: { includeViewSettings?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];

        if (includeViewSettings) {
            actions.push({
                key: "viewSettings",
                label: t("viewSettings"),
                href: `/${site.orgId}/settings/sites/${site.nice}`
            });
        }

        actions.push(
            {
                key: "viewPublicResources",
                label: t("sitesTableViewPublicResources"),
                href: `/${site.orgId}/settings/resources/public?siteId=${site.id}`
            },
            {
                key: "viewPrivateResources",
                label: t("sitesTableViewPrivateResources"),
                href: `/${site.orgId}/settings/resources/private?siteId=${site.id}`
            },
            {
                key: "exportBlueprint",
                label: t("sitesTableExportBlueprint"),
                onSelect: () => setExportingSite(site)
            }
        );

        if (site.type === "newt") {
            actions.push({
                key: "restart",
                label: t("siteRestartButton"),
                primary: true,
                separatorBefore: true,
                onSelect: () => setRestartingSite(site)
            });
        }

        actions.push({
            key: "delete",
            label: t("sitesTableDeleteSite"),
            destructive: true,
            separatorBefore: true,
            onSelect: () => setDeletingSite({ site, withResources: false })
        });

        if (
            site.resourceCount !== undefined &&
            site.resourceCount <= MAX_RESOURCES_FOR_DELETE_WITH_RESOURCES
        ) {
            actions.push({
                key: "deleteWithResources",
                label: t("sitesTableDeleteSiteAndResources"),
                destructive: true,
                onSelect: () => setDeletingSite({ site, withResources: true })
            });
        }

        return actions;
    }

    const dialogs = (
        <>
            {restartingSite && (
                <ConfirmDeleteDialog
                    open={Boolean(restartingSite)}
                    setOpen={(val) => {
                        if (!val) setRestartingSite(null);
                    }}
                    dialog={
                        <p>
                            {t.rich("siteRestartDialogMessage", {
                                name: restartingSite.name,
                                b: (chunks) => <b>{chunks}</b>
                            })}
                        </p>
                    }
                    buttonText={t("siteRestartButton")}
                    onConfirm={() => restartSite(restartingSite)}
                    string={restartingSite.name}
                    warningText={t("siteRestartWarning")}
                    title={t("siteRestartTitle")}
                />
            )}

            {deletingSite && (
                <ConfirmDeleteDialog
                    open={Boolean(deletingSite)}
                    setOpen={(val) => {
                        if (!val) setDeletingSite(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>
                                {deletingSite.withResources
                                    ? t("siteQuestionRemoveAndResources")
                                    : t("siteQuestionRemove")}
                            </p>
                            <p>
                                {deletingSite.withResources
                                    ? t("siteMessageRemoveAndResources")
                                    : t("siteMessageRemove")}
                            </p>
                        </div>
                    }
                    buttonText={
                        deletingSite.withResources
                            ? t("siteConfirmDeleteAndResources")
                            : t("siteConfirmDelete")
                    }
                    onConfirm={() =>
                        deleteSite(
                            deletingSite.site,
                            deletingSite.withResources
                        )
                    }
                    string={deletingSite.site.name}
                    title={
                        deletingSite.withResources
                            ? t("siteDeleteAndResources")
                            : t("siteDelete")
                    }
                />
            )}

            {exportingSite && (
                <ExportBlueprintModal
                    open={Boolean(exportingSite)}
                    setOpen={(val) => {
                        if (!val) setExportingSite(null);
                    }}
                    endpoint={`/site/${exportingSite.id}/blueprint`}
                    resourceName={exportingSite.nice || exportingSite.name}
                    description={t("sitesTableExportBlueprintDescription", {
                        name: exportingSite.name
                    })}
                />
            )}
        </>
    );

    return { getActions, dialogs };
}

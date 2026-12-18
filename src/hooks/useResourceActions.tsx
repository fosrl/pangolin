"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import ExportBlueprintModal from "@app/components/ExportBlueprintModal";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { getPrivateResourceSettingsHref } from "@app/lib/launcherResourceAdminHref";
import { useTranslations } from "next-intl";
import { useState } from "react";

/** public = proxy resource (`/resource`), private = site resource (`/site-resource`). */
export type ResourceKind = "public" | "private";

export type ResourceActionTarget = {
    id: number;
    nice: string;
    name: string;
    orgId: string;
};

type UseResourceActionsOptions = {
    kind: ResourceKind;
    /** Called after a resource is deleted. */
    onDeleted: () => void;
};

/**
 * Actions shared by the resource table row menus and the resource pages.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useResourceActions({
    kind,
    onDeleted
}: UseResourceActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const [deletingResource, setDeletingResource] =
        useState<ResourceActionTarget | null>(null);
    const [exportingResource, setExportingResource] =
        useState<ResourceActionTarget | null>(null);

    const apiPath = kind === "public" ? "resource" : "site-resource";

    async function deleteResource(resource: ResourceActionTarget) {
        try {
            await api.delete(`/${apiPath}/${resource.id}`);
        } catch (e) {
            console.error(t("resourceErrorDelte"), e);
            toast({
                variant: "destructive",
                title: t("resourceErrorDelte"),
                description: formatAxiosError(e, t("resourceErrorDelte"))
            });
            return;
        }
        setDeletingResource(null);
        onDeleted();
    }

    function getActions(
        resource: ResourceActionTarget,
        { includeViewSettings = false }: { includeViewSettings?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];

        if (includeViewSettings) {
            actions.push({
                key: "viewSettings",
                label: t("viewSettings"),
                href:
                    kind === "public"
                        ? `/${resource.orgId}/settings/resources/public/${resource.nice}`
                        : getPrivateResourceSettingsHref(
                              resource.orgId,
                              resource.nice
                          )
            });
        }

        actions.push(
            {
                key: "exportBlueprint",
                label: t("exportAsBlueprint"),
                onSelect: () => setExportingResource(resource)
            },
            {
                key: "delete",
                label: t("delete"),
                destructive: true,
                separatorBefore: true,
                onSelect: () => setDeletingResource(resource)
            }
        );

        return actions;
    }

    const dialogs = (
        <>
            {deletingResource && (
                <ConfirmDeleteDialog
                    open={Boolean(deletingResource)}
                    setOpen={(val) => {
                        if (!val) setDeletingResource(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>{t("resourceQuestionRemove")}</p>
                            <p>{t("resourceMessageRemove")}</p>
                        </div>
                    }
                    buttonText={t("resourceDeleteConfirm")}
                    onConfirm={() => deleteResource(deletingResource)}
                    string={deletingResource.name}
                    title={t("resourceDelete")}
                />
            )}

            {exportingResource && (
                <ExportBlueprintModal
                    open={Boolean(exportingResource)}
                    setOpen={(val) => {
                        if (!val) setExportingResource(null);
                    }}
                    endpoint={`/${apiPath}/${exportingResource.id}/blueprint`}
                    resourceName={
                        exportingResource.nice || exportingResource.name
                    }
                />
            )}
        </>
    );

    return { getActions, dialogs };
}

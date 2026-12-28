"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type AdminIdpActionTarget = {
    idpId: number;
    name: string;
};

type UseAdminIdpActionsOptions = {
    /** Called after the IdP is deleted. */
    onDeleted: () => void;
};

/**
 * Actions shared by the server admin IdPs table row menu and the IdP's page.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useAdminIdpActions({ onDeleted }: UseAdminIdpActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const [deletingIdp, setDeletingIdp] = useState<AdminIdpActionTarget | null>(
        null
    );

    async function deleteIdp(target: AdminIdpActionTarget) {
        try {
            await api.delete(`/idp/${target.idpId}`);
        } catch (e) {
            toast({
                title: t("error"),
                description: formatAxiosError(e),
                variant: "destructive"
            });
            return;
        }
        toast({
            title: t("success"),
            description: t("idpDeletedDescription")
        });
        setDeletingIdp(null);
        onDeleted();
    }

    function getActions(
        target: AdminIdpActionTarget,
        { includeViewSettings = false }: { includeViewSettings?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];

        if (includeViewSettings) {
            actions.push({
                key: "viewSettings",
                label: t("viewSettings"),
                href: `/admin/idp/${target.idpId}/general`
            });
        }

        actions.push({
            key: "delete",
            label: t("delete"),
            destructive: true,
            onSelect: () => setDeletingIdp(target)
        });

        return actions;
    }

    const dialogs = deletingIdp && (
        <ConfirmDeleteDialog
            open={Boolean(deletingIdp)}
            setOpen={(val) => {
                if (!val) setDeletingIdp(null);
            }}
            dialog={
                <div className="space-y-2">
                    <p>
                        {t("idpQuestionRemove", {
                            name: deletingIdp.name
                        })}
                    </p>
                    <p>
                        <b>{t("idpMessageRemove")}</b>
                    </p>
                    <p>{t("idpMessageConfirm")}</p>
                </div>
            }
            buttonText={t("idpConfirmDelete")}
            onConfirm={() => deleteIdp(deletingIdp)}
            string={deletingIdp.name}
            title={t("idpDelete")}
        />
    );

    return { getActions, dialogs };
}

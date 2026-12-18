"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type RemoteExitNodeActionTarget = {
    id: string;
    name: string;
    orgId: string;
};

type UseRemoteExitNodeActionsOptions = {
    /** Called after a node is deleted. */
    onDeleted: (id: string) => void;
};

/**
 * Actions shared by the remote exit nodes table row menu and the node's page.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useRemoteExitNodeActions({
    onDeleted
}: UseRemoteExitNodeActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const [deletingNode, setDeletingNode] =
        useState<RemoteExitNodeActionTarget | null>(null);

    async function deleteNode(node: RemoteExitNodeActionTarget) {
        try {
            await api.delete(`/org/${node.orgId}/remote-exit-node/${node.id}`);
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("remoteExitNodeErrorDelete"),
                description: formatAxiosError(e, t("remoteExitNodeErrorDelete"))
            });
            return;
        }
        setDeletingNode(null);
        onDeleted(node.id);
    }

    function getActions(
        node: RemoteExitNodeActionTarget,
        { includeViewSettings = false }: { includeViewSettings?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];

        if (includeViewSettings) {
            actions.push({
                key: "viewSettings",
                label: t("viewSettings"),
                href: `/${node.orgId}/settings/remote-exit-nodes/${node.id}`
            });
        }

        actions.push({
            key: "delete",
            label: t("delete"),
            destructive: true,
            onSelect: () => setDeletingNode(node)
        });

        return actions;
    }

    const dialogs = deletingNode && (
        <ConfirmDeleteDialog
            open={Boolean(deletingNode)}
            setOpen={(val) => {
                if (!val) setDeletingNode(null);
            }}
            dialog={
                <div className="space-y-2">
                    <p>{t("remoteExitNodeQuestionRemove")}</p>
                    <p>{t("remoteExitNodeMessageRemove")}</p>
                </div>
            }
            buttonText={t("remoteExitNodeConfirmDelete")}
            onConfirm={() => deleteNode(deletingNode)}
            string={deletingNode.name}
            title={t("remoteExitNodeDelete")}
        />
    );

    return { getActions, dialogs };
}

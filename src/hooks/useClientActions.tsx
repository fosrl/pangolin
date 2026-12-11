"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { build } from "@server/build";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type ClientActionTarget = {
    id: number;
    name: string;
    orgId: string;
    /** Set for user devices; machine clients have none. */
    userId: string | null;
    archived?: boolean | null;
    blocked?: boolean | null;
    approvalState?: "approved" | "pending" | "denied" | null;
};

type UseClientActionsOptions = {
    /** Called after an action changes the client (not after delete). */
    onChanged: () => void;
    /** Called after a client is deleted. */
    onDeleted: () => void;
};

/**
 * Actions shared by the user device and machine client table row menus and
 * the client page's info card. Render `dialogs` once in the component that
 * uses the hook.
 */
export function useClientActions({
    onChanged,
    onDeleted
}: UseClientActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    // Restart or disconnect waiting on the confirm dialog.
    const [pendingAction, setPendingAction] = useState<{
        client: ClientActionTarget;
        action: "restart" | "disconnect";
    } | null>(null);
    const [deletingClient, setDeletingClient] =
        useState<ClientActionTarget | null>(null);

    async function postAction(
        client: ClientActionTarget,
        path: "archive" | "unarchive" | "block" | "unblock",
        errorTitle: string
    ) {
        try {
            await api.post(`/client/${client.id}/${path}`);
        } catch (e) {
            toast({
                variant: "destructive",
                title: errorTitle,
                description: formatAxiosError(e, errorTitle)
            });
        }
        onChanged();
    }

    async function disconnectClient(client: ClientActionTarget) {
        try {
            await api.post(`/client/${client.id}/disconnect`);
            toast({
                title: t("success"),
                description: t("clientDisconnectedDescription")
            });
            onChanged();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("error"),
                description: formatAxiosError(e)
            });
        }
    }

    async function restartClient(client: ClientActionTarget) {
        try {
            await api.post(`/client/${client.id}/restart`);
            toast({
                title: t("success"),
                description: t("clientRestartRequestedDescription")
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("error"),
                description: formatAxiosError(e)
            });
        }
    }

    async function decideApproval(
        client: ClientActionTarget,
        decision: "approved" | "denied"
    ) {
        try {
            const approvalsRes = await api.get<{
                data: {
                    approvals: Array<{ approvalId: number; clientId: number }>;
                };
            }>(
                `/org/${client.orgId}/approvals?approvalState=pending&clientId=${client.id}`
            );

            const approval = approvalsRes.data.data.approvals[0];

            if (!approval) {
                toast({
                    variant: "destructive",
                    title: t("error"),
                    description: t("accessApprovalErrorUpdateDescription")
                });
                return;
            }

            await api.put(
                `/org/${client.orgId}/approvals/${approval.approvalId}`,
                { decision }
            );

            toast({
                title: t("accessApprovalUpdated"),
                description:
                    decision === "approved"
                        ? t("accessApprovalApprovedDescription")
                        : t("accessApprovalDeniedDescription")
            });

            onChanged();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("accessApprovalErrorUpdate"),
                description: formatAxiosError(
                    e,
                    t("accessApprovalErrorUpdateDescription")
                )
            });
        }
    }

    async function deleteClient(client: ClientActionTarget) {
        try {
            await api.delete(`/client/${client.id}`);
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("clientErrorDelete"),
                description: formatAxiosError(e, t("clientErrorDelete"))
            });
            return;
        }
        setDeletingClient(null);
        onDeleted();
    }

    function getActions(client: ClientActionTarget): EntityAction[] {
        const actions: EntityAction[] = [];

        if (client.approvalState === "pending" && build !== "oss") {
            actions.push(
                {
                    key: "approve",
                    label: t("approve"),
                    primary: true,
                    onSelect: () => decideApproval(client, "approved")
                },
                {
                    key: "deny",
                    label: t("deny"),
                    primary: true,
                    onSelect: () => decideApproval(client, "denied")
                }
            );
        }

        actions.push(
            {
                key: "restart",
                label: t("clientRestart"),
                onSelect: () => setPendingAction({ client, action: "restart" })
            },
            {
                key: "disconnect",
                label: t("clientDisconnect"),
                primary: true,
                onSelect: () =>
                    setPendingAction({ client, action: "disconnect" })
            },
            client.archived
                ? {
                      key: "unarchive",
                      label: t("actionUnarchiveClient"),
                      onSelect: () =>
                          postAction(
                              client,
                              "unarchive",
                              t("clientErrorUnarchive")
                          )
                  }
                : {
                      key: "archive",
                      label: t("actionArchiveClient"),
                      onSelect: () =>
                          postAction(client, "archive", t("clientErrorArchive"))
                  },
            client.blocked
                ? {
                      key: "unblock",
                      label: t("actionUnblockClient"),
                      primary: true,
                      onSelect: () =>
                          postAction(client, "unblock", t("clientErrorUnblock"))
                  }
                : {
                      key: "block",
                      label: t("actionBlockClient"),
                      primary: true,
                      onSelect: () =>
                          postAction(client, "block", t("clientErrorBlock"))
                  }
        );

        if (!client.userId) {
            actions.push({
                key: "delete",
                label: t("delete"),
                destructive: true,
                separatorBefore: true,
                onSelect: () => setDeletingClient(client)
            });
        }

        return actions;
    }

    const dialogs = (
        <>
            {pendingAction && (
                <ConfirmDeleteDialog
                    open={Boolean(pendingAction)}
                    setOpen={(val) => {
                        if (!val) setPendingAction(null);
                    }}
                    dialog={
                        <p>
                            {t.rich(
                                pendingAction.action === "restart"
                                    ? "clientRestartDialogMessage"
                                    : "clientDisconnectDialogMessage",
                                {
                                    name: pendingAction.client.name,
                                    b: (chunks) => <b>{chunks}</b>
                                }
                            )}
                        </p>
                    }
                    buttonText={
                        pendingAction.action === "restart"
                            ? t("clientRestartButton")
                            : t("clientDisconnectButton")
                    }
                    onConfirm={() =>
                        pendingAction.action === "restart"
                            ? restartClient(pendingAction.client)
                            : disconnectClient(pendingAction.client)
                    }
                    string={pendingAction.client.name}
                    warningText={
                        pendingAction.action === "restart"
                            ? t("clientRestartWarning")
                            : t("clientDisconnectWarning")
                    }
                    title={
                        pendingAction.action === "restart"
                            ? t("clientRestartTitle")
                            : t("clientDisconnectTitle")
                    }
                />
            )}
            {deletingClient && (
                <ConfirmDeleteDialog
                    open={Boolean(deletingClient)}
                    setOpen={(val) => {
                        if (!val) setDeletingClient(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>{t("deleteClientQuestion")}</p>
                            <p>{t("clientMessageRemove")}</p>
                        </div>
                    }
                    buttonText={t("actionDeleteClient")}
                    onConfirm={() => deleteClient(deletingClient)}
                    string={deletingClient.name}
                    title={t("actionDeleteClient")}
                />
            )}
        </>
    );

    return { getActions, dialogs };
}

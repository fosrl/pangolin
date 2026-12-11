"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import {
    Credenza,
    CredenzaBody,
    CredenzaClose,
    CredenzaContent,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { useUserContext } from "@app/hooks/useUserContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type OrgIdpActionTarget = {
    idpId: number;
    name: string;
    orgId: string;
    /** The other orgs the IdP is shared with, excluding this one. */
    sharedWithOrgs: { orgId: string; orgName: string }[];
};

type UseOrgIdpActionsOptions = {
    /** Called after the IdP is deleted or unassociated from the org. */
    onRemoved: () => void;
};

function isUserMemberOfIdp(
    userIdpId: number | null | undefined,
    idpId: number
) {
    return userIdpId != null && userIdpId === idpId;
}

/**
 * Actions shared by the org IdPs table row menu and the IdP's page.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useOrgIdpActions({ onRemoved }: UseOrgIdpActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const { user } = useUserContext();

    const [deletingIdp, setDeletingIdp] = useState<OrgIdpActionTarget | null>(
        null
    );
    const [unassociatingIdp, setUnassociatingIdp] =
        useState<OrgIdpActionTarget | null>(null);
    // Set when delete is chosen on an IdP other orgs still use.
    const [sharedDeleteIdp, setSharedDeleteIdp] =
        useState<OrgIdpActionTarget | null>(null);

    async function deleteIdp(target: OrgIdpActionTarget) {
        try {
            await api.delete(`/org/${target.orgId}/idp/${target.idpId}`);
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
        onRemoved();
    }

    async function unassociateIdp(target: OrgIdpActionTarget) {
        try {
            await api.delete(
                `/org/${target.orgId}/idp/${target.idpId}/association`
            );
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
            description: t("idpUnassociatedDescription")
        });
        setUnassociatingIdp(null);
        onRemoved();
    }

    function getActions(
        target: OrgIdpActionTarget,
        { includeViewSettings = false }: { includeViewSettings?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];
        const isShared = target.sharedWithOrgs.length > 0;

        if (includeViewSettings) {
            actions.push({
                key: "viewSettings",
                label: t("viewSettings"),
                href: `/${target.orgId}/settings/idp/${target.idpId}/general`
            });
        }

        if (isShared) {
            actions.push({
                key: "unassociate",
                label: t("idpUnassociateMenu"),
                onSelect: () => setUnassociatingIdp(target)
            });
        }

        actions.push({
            key: "delete",
            label: t("idpDeleteAllOrgsMenu"),
            destructive: true,
            onSelect: () =>
                isShared ? setSharedDeleteIdp(target) : setDeletingIdp(target)
        });

        return actions;
    }

    const dialogs = (
        <>
            {deletingIdp && (
                <ConfirmDeleteDialog
                    open={Boolean(deletingIdp)}
                    setOpen={(val) => {
                        if (!val) setDeletingIdp(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>{t("idpDeleteGlobalQuestion")}</p>
                            <p>{t("idpDeleteGlobalDescription")}</p>
                        </div>
                    }
                    buttonText={
                        isUserMemberOfIdp(user.idpId, deletingIdp.idpId)
                            ? t("idpConfirmDeleteAndRemoveMeFromOrg")
                            : t("idpConfirmDelete")
                    }
                    onConfirm={() => deleteIdp(deletingIdp)}
                    string={
                        isUserMemberOfIdp(user.idpId, deletingIdp.idpId)
                            ? t("idpConfirmDeleteAndRemoveMeFromOrg")
                            : deletingIdp.name
                    }
                    title={t("idpDelete")}
                />
            )}
            {unassociatingIdp && (
                <ConfirmDeleteDialog
                    open={Boolean(unassociatingIdp)}
                    setOpen={(val) => {
                        if (!val) setUnassociatingIdp(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>{t("idpUnassociateQuestion")}</p>
                            <p>{t("idpUnassociateDescription")}</p>
                        </div>
                    }
                    buttonText={
                        isUserMemberOfIdp(user.idpId, unassociatingIdp.idpId)
                            ? t("idpUnassociateAndRemoveMeFromOrg")
                            : t("idpUnassociateConfirm")
                    }
                    onConfirm={() => unassociateIdp(unassociatingIdp)}
                    string={
                        isUserMemberOfIdp(user.idpId, unassociatingIdp.idpId)
                            ? t("idpUnassociateAndRemoveMeFromOrg")
                            : unassociatingIdp.name
                    }
                    title={t("idpUnassociateTitle")}
                    warningText={t("idpUnassociateWarning")}
                />
            )}
            <Credenza
                open={sharedDeleteIdp !== null}
                onOpenChange={(open) => {
                    if (!open) setSharedDeleteIdp(null);
                }}
            >
                <CredenzaContent>
                    <CredenzaHeader>
                        <CredenzaTitle>
                            {t("idpDeleteSharedTitle")}
                        </CredenzaTitle>
                    </CredenzaHeader>
                    <CredenzaBody className="space-y-3">
                        <p>
                            {t("idpDeleteSharedDescription", {
                                name: sharedDeleteIdp?.name ?? "",
                                count:
                                    sharedDeleteIdp?.sharedWithOrgs.length ?? 0
                            })}
                        </p>
                        <ul className="list-disc space-y-1 pl-5">
                            {(sharedDeleteIdp?.sharedWithOrgs ?? []).map(
                                (o) => (
                                    <li key={o.orgId} className="break-all">
                                        {o.orgName}
                                    </li>
                                )
                            )}
                        </ul>
                    </CredenzaBody>
                    <CredenzaFooter>
                        <CredenzaClose asChild>
                            <Button variant="outline">{t("close")}</Button>
                        </CredenzaClose>
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </>
    );

    return { getActions, dialogs };
}

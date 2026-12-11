"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import CopyToClipboard from "@app/components/CopyToClipboard";
import {
    Credenza,
    CredenzaBody,
    CredenzaClose,
    CredenzaContent,
    CredenzaDescription,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useUserContext } from "@app/hooks/useUserContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type AdminUserActionTarget = {
    id: string;
    name: string | null;
    username: string;
    email: string | null;
    type: string;
    serverAdmin?: boolean;
};

type PasswordResetCode = {
    token: string;
    email: string;
    url: string;
};

type UseAdminUserActionsOptions = {
    /** Called after a change that leaves the user in place (promote, demote). */
    onChanged: () => void;
    /** Called after the user is deleted. */
    onDeleted: () => void;
};

/**
 * Actions on a user from the server admin: shared by the admin users table
 * row menu and the admin user page. Render `dialogs` once.
 */
export function useAdminUserActions({
    onChanged,
    onDeleted
}: UseAdminUserActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const currentUser = useUserContext();

    const [deleting, setDeleting] = useState<AdminUserActionTarget | null>(
        null
    );
    const [promoting, setPromoting] = useState<AdminUserActionTarget | null>(
        null
    );
    const [demoting, setDemoting] = useState<AdminUserActionTarget | null>(
        null
    );
    const [isGeneratingCode, setIsGeneratingCode] = useState(false);
    const [resetCode, setResetCode] = useState<PasswordResetCode | null>(null);

    const displayName = (u: AdminUserActionTarget) =>
        getUserDisplayName({
            email: u.email,
            name: u.name,
            username: u.username
        });

    async function deleteUser(target: AdminUserActionTarget) {
        try {
            await api.delete(`/user/${target.id}`);
        } catch (e) {
            console.error(t("userErrorDelete"), e);
            toast({
                variant: "destructive",
                title: t("userErrorDelete"),
                description: formatAxiosError(e, t("userErrorDelete"))
            });
            return;
        }
        setDeleting(null);
        onDeleted();
    }

    async function generatePasswordResetCode(target: AdminUserActionTarget) {
        setIsGeneratingCode(true);
        try {
            const res = await api.post(
                `/user/${target.id}/generate-password-reset-code`
            );
            const envelope = res.data as { data?: PasswordResetCode };
            if (envelope?.data) {
                setResetCode(envelope.data);
            }
        } catch (e) {
            console.error("Failed to generate password reset code", e);
            toast({
                variant: "destructive",
                title: t("error"),
                description: formatAxiosError(e, t("errorOccurred"))
            });
        } finally {
            setIsGeneratingCode(false);
        }
    }

    async function setServerAdmin(
        target: AdminUserActionTarget,
        serverAdmin: boolean
    ) {
        const errorKey = serverAdmin
            ? "promoteServerAdminError"
            : "demoteServerAdminError";
        try {
            await api.post(`/user/${target.id}/server-admin`, {
                serverAdmin
            });
            toast({
                title: t(
                    serverAdmin
                        ? "promoteServerAdminSuccess"
                        : "demoteServerAdminSuccess"
                ),
                description: t(
                    serverAdmin
                        ? "promoteServerAdminSuccessDescription"
                        : "demoteServerAdminSuccessDescription",
                    { selectedUser: displayName(target) }
                )
            });
            onChanged();
        } catch (e) {
            console.error(t(errorKey), e);
            toast({
                variant: "destructive",
                title: t(errorKey),
                description: formatAxiosError(e, t(errorKey))
            });
        } finally {
            setPromoting(null);
            setDemoting(null);
        }
    }

    function getActions(target: AdminUserActionTarget): EntityAction[] {
        const actions: EntityAction[] = [];
        const isInternal = target.type === "internal";

        if (isInternal) {
            actions.push({
                key: "generatePasswordResetCode",
                label: t("generatePasswordResetCode"),
                onSelect: () => {
                    if (!isGeneratingCode) {
                        void generatePasswordResetCode(target);
                    }
                }
            });
        }
        if (isInternal && !target.serverAdmin) {
            actions.push({
                key: "promote",
                label: t("promoteServerAdmin"),
                onSelect: () => setPromoting(target)
            });
        }
        if (
            isInternal &&
            target.serverAdmin &&
            target.id !== currentUser.user.userId
        ) {
            actions.push({
                key: "demote",
                label: t("demoteServerAdmin"),
                onSelect: () => setDemoting(target)
            });
        }
        actions.push({
            key: "delete",
            label: t("delete"),
            destructive: true,
            separatorBefore: true,
            onSelect: () => setDeleting(target)
        });

        return actions;
    }

    const dialogs = (
        <>
            {deleting && (
                <ConfirmDeleteDialog
                    open={Boolean(deleting)}
                    setOpen={(val) => {
                        if (!val) setDeleting(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>
                                {t("userQuestionRemove", {
                                    selectedUser: displayName(deleting)
                                })}
                            </p>
                            <p>
                                <b>{t("userMessageRemove")}</b>
                            </p>
                            <p>{t("userMessageConfirm")}</p>
                        </div>
                    }
                    buttonText={t("userDeleteConfirm")}
                    onConfirm={() => deleteUser(deleting)}
                    string={displayName(deleting)}
                    title={t("userDeleteServer")}
                />
            )}

            {promoting && (
                <ConfirmDeleteDialog
                    open={Boolean(promoting)}
                    setOpen={(val) => {
                        if (!val) setPromoting(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>
                                {t("promoteServerAdminQuestion", {
                                    selectedUser: displayName(promoting)
                                })}
                            </p>
                            <p>{t("promoteServerAdminMessage")}</p>
                        </div>
                    }
                    buttonText={t("promoteServerAdminConfirm")}
                    onConfirm={() => setServerAdmin(promoting, true)}
                    string={displayName(promoting)}
                    warningText={t("promoteServerAdminWarning")}
                    title={t("promoteServerAdminTitle")}
                />
            )}

            {demoting && (
                <ConfirmDeleteDialog
                    open={Boolean(demoting)}
                    setOpen={(val) => {
                        if (!val) setDemoting(null);
                    }}
                    dialog={
                        <div className="space-y-2">
                            <p>
                                {t("demoteServerAdminQuestion", {
                                    selectedUser: displayName(demoting)
                                })}
                            </p>
                            <p>
                                {t("demoteServerAdminMessage", {
                                    selectedUser: displayName(demoting)
                                })}
                            </p>
                        </div>
                    }
                    buttonText={t("demoteServerAdminConfirm")}
                    onConfirm={() => setServerAdmin(demoting, false)}
                    string={displayName(demoting)}
                    warningText={t("demoteServerAdminWarning")}
                    title={t("demoteServerAdminTitle")}
                />
            )}

            <Credenza
                open={Boolean(resetCode)}
                onOpenChange={(open) => {
                    if (!open) setResetCode(null);
                }}
            >
                <CredenzaContent>
                    <CredenzaHeader>
                        <CredenzaTitle>
                            {t("passwordResetCodeGenerated")}
                        </CredenzaTitle>
                        <CredenzaDescription>
                            {t("passwordResetCodeGeneratedDescription")}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        {resetCode && (
                            <div className="space-y-4">
                                <div>
                                    <label className="text-sm font-medium mb-2 block">
                                        {t("email")}
                                    </label>
                                    <CopyToClipboard text={resetCode.email} />
                                </div>
                                <div>
                                    <label className="text-sm font-medium mb-2 block">
                                        {t("passwordResetCode")}
                                    </label>
                                    <CopyToClipboard text={resetCode.token} />
                                </div>
                                <div>
                                    <label className="text-sm font-medium mb-2 block">
                                        {t("passwordResetUrl")}
                                    </label>
                                    <CopyToClipboard
                                        text={resetCode.url}
                                        isLink={true}
                                    />
                                </div>
                            </div>
                        )}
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

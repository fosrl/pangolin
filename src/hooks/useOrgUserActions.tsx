"use client";

import type { EntityAction } from "@app/components/ActionMenuItems";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { useUserContext } from "@app/hooks/useUserContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type OrgUserActionTarget = {
    id: string;
    orgId: string;
    email: string | null;
    name: string | null;
    username: string;
    idpId: number | null;
    isOwner: boolean;
};

type UseOrgUserActionsOptions = {
    /** Called after a user is removed. `removedSelf` is true when it was you. */
    onRemoved: (removedSelf: boolean) => void;
};

/**
 * Actions shared by the org users table row menu and the user's page.
 * Render `dialogs` once in the component that uses the hook.
 */
export function useOrgUserActions({ onRemoved }: UseOrgUserActionsOptions) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const { user } = useUserContext();

    const [removingUser, setRemovingUser] =
        useState<OrgUserActionTarget | null>(null);

    const isRemovingSelf =
        !!removingUser &&
        !!user &&
        `${removingUser.username}-${removingUser.idpId}` ===
            `${user.username}-${user.idpId}`;

    async function removeUser(target: OrgUserActionTarget, self: boolean) {
        try {
            await api.delete(`/org/${target.orgId}/user/${target.id}`);
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("userErrorOrgRemove"),
                description: formatAxiosError(
                    e,
                    t("userErrorOrgRemoveDescription")
                )
            });
            return;
        }
        toast({
            variant: "default",
            title: t("userOrgRemoved"),
            description: t("userOrgRemovedDescription", {
                email: target.email || ""
            })
        });
        setRemovingUser(null);
        onRemoved(self);
    }

    function getActions(
        target: OrgUserActionTarget,
        { includeManage = false }: { includeManage?: boolean } = {}
    ): EntityAction[] {
        const actions: EntityAction[] = [];

        if (includeManage) {
            actions.push({
                key: "manage",
                label: t("accessUserManage"),
                href: `/${target.orgId}/settings/access/users/${target.id}`
            });
        }

        if (!target.isOwner) {
            actions.push({
                key: "remove",
                label: t("accessUserRemove"),
                destructive: true,
                onSelect: () => setRemovingUser(target)
            });
        }

        return actions;
    }

    const dialogs = removingUser && (
        <ConfirmDeleteDialog
            open={Boolean(removingUser)}
            setOpen={(val) => {
                if (!val) setRemovingUser(null);
            }}
            dialog={
                <div className="space-y-2">
                    <p>
                        {t(
                            isRemovingSelf
                                ? "userQuestionOrgRemoveSelf"
                                : "userQuestionOrgRemove"
                        )}
                    </p>
                    <p>
                        {t(
                            isRemovingSelf
                                ? "userMessageOrgRemoveSelf"
                                : "userMessageOrgRemove"
                        )}
                    </p>
                </div>
            }
            buttonText={t(
                isRemovingSelf
                    ? "userRemoveOrgConfirmSelf"
                    : "userRemoveOrgConfirm"
            )}
            warningText={
                isRemovingSelf ? t("userRemoveOrgSelfWarning") : undefined
            }
            onConfirm={() => removeUser(removingUser, isRemovingSelf)}
            string={
                isRemovingSelf
                    ? t("userRemoveOrgConfirmPhraseSelf")
                    : getUserDisplayName({
                          email: removingUser.email,
                          name: removingUser.name,
                          username: removingUser.username
                      })
            }
            title={t(isRemovingSelf ? "userRemoveOrgSelf" : "userRemoveOrg")}
        />
    );

    return { getActions, dialogs };
}

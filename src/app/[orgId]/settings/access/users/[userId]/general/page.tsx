"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import OrgRolesTagField from "@app/components/OrgRolesTagField";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { Button } from "@app/components/ui/button";
import { DescribedSelect } from "@app/components/DescribedSelect";
import {
    Form,
    FormControl,
    FormField,
    FormDescription,
    FormItem,
    FormLabel
} from "@app/components/ui/form";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { userOrgUserContext } from "@app/hooks/useOrgUserContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { useUserContext } from "@app/hooks/useUserContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { build } from "@server/build";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    getRoleManagement,
    roleManagementColumns,
    roleManagementValues,
    type RoleManagement
} from "@server/lib/userOrgRoleSources";
import { UserType } from "@server/types/UserTypes";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

const ROLE_MANAGEMENT_LABELS: Record<
    RoleManagement,
    { title: string; description: string }
> = {
    idp: {
        title: "roleManagementIdp",
        description: "roleManagementIdpDescription"
    },
    idpWithManual: {
        title: "roleManagementIdpWithManual",
        description: "roleManagementIdpWithManualDescription"
    },
    manual: {
        title: "roleManagementManual",
        description: "roleManagementManualDescription"
    }
};

export default function GeneralPage() {
    const { orgUser: user, updateOrgUser } = userOrgUserContext();
    const { user: sessionUser } = useUserContext();
    const { env } = useEnvContext();

    const api = createApiClient({ env });

    const { orgId } = useParams();

    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();
    const isPaid = isPaidUser(tierMatrix.fullRbac);
    const supportsMultipleRolesPerUser = isPaid;
    const showMultiRolePaywallMessage =
        !env.flags.disableEnterpriseFeatures &&
        ((build === "saas" && !isPaid) ||
            (build === "enterprise" && !isPaid) ||
            (build === "oss" && !isPaid));

    const generalFormSchema = z.object({
        username: z.string(),
        roleManagement: z.enum(roleManagementValues),
        roles: z
            .array(
                z.object({
                    id: z.string(),
                    text: z.string(),
                    isAdmin: z.boolean().optional()
                })
            )
            .min(1, { message: t("accessRoleSelectPlease") })
    });

    const savedRoleManagement = getRoleManagement({
        autoManaged: user.autoManaged,
        allowManualRoles: user.allowManualRoles
    });
    const savedRoleTags = (user.roles ?? []).map((r) => ({
        id: r.roleId.toString(),
        text: r.name,
        isAdmin: r.isAdmin === true
    }));

    const form = useForm({
        resolver: zodResolver(generalFormSchema),
        defaultValues: {
            username: user.username!,
            roleManagement: savedRoleManagement,
            roles: savedRoleTags
        }
    });

    const currentRoleIds = user.roleIds ?? [];

    useEffect(() => {
        form.setValue("roles", savedRoleTags);
        form.setValue("roleManagement", savedRoleManagement);
    }, [user.userId, savedRoleManagement, currentRoleIds.join(",")]);

    const roleManagement = useWatch({
        control: form.control,
        name: "roleManagement"
    });

    // the IdP owns the roles: show the saved ones, unchanged
    useEffect(() => {
        if (roleManagement === "idp") {
            form.setValue("roles", savedRoleTags);
            form.clearErrors("roles");
        }
    }, [roleManagement]);

    // roles the IdP assigned can't be removed while it manages the user
    const syncedRoleIds = useMemo(
        () =>
            new Set(
                (user.roles ?? [])
                    .filter((r) => !r.manuallyAssigned)
                    .map((r) => r.roleId.toString())
            ),
        [user.roles]
    );

    // manual additions mean several roles per user
    const roleManagementOptions = roleManagementValues
        .filter(
            (value) =>
                value !== "idpWithManual" ||
                supportsMultipleRolesPerUser ||
                savedRoleManagement === "idpWithManual"
        )
        .map((value) => ({
            value,
            title: t(ROLE_MANAGEMENT_LABELS[value].title),
            description: t(ROLE_MANAGEMENT_LABELS[value].description)
        }));

    const rolesDescription =
        roleManagement === "idp"
            ? t("roleManagementRolesFromIdp")
            : roleManagement === "idpWithManual"
              ? t("roleManagementRolesWithManual")
              : undefined;

    const paywallMessage =
        build === "saas"
            ? t("singleRolePerUserPlanNotice")
            : t("singleRolePerUserEditionNotice");

    const [isSaving, setIsSaving] = useState(false);
    const [confirmRemoveOwnAdminOpen, setConfirmRemoveOwnAdminOpen] =
        useState(false);

    async function executeSave() {
        const values = form.getValues();

        setIsSaving(true);
        try {
            const roleIds = values.roles.map((r) => parseInt(r.id, 10));
            const rolesChanged =
                roleIds.length !== currentRoleIds.length ||
                roleIds.some((id) => !currentRoleIds.includes(id));

            // the role management goes first: it decides which role changes
            // the server accepts
            const columns = roleManagementColumns(values.roleManagement);
            if (values.roleManagement !== savedRoleManagement) {
                await api.post(`/org/${orgId}/user/${user.userId}`, columns);
            }

            // with "idp" the roles aren't editable and stay as they are
            if (rolesChanged && values.roleManagement !== "idp") {
                await (supportsMultipleRolesPerUser
                    ? api.post(`/user/${user.userId}/org/${orgId}/roles`, {
                          roleIds
                      })
                    : api.post(`/role/${roleIds[0]}/add/${user.userId}`));
            }

            // roles that stay keep their source, new ones are manual
            const savedRoles = new Map(
                (user.roles ?? []).map((r) => [r.roleId, r])
            );
            updateOrgUser({
                roleIds,
                roles: values.roles.map((r) => {
                    const roleId = parseInt(r.id, 10);
                    return {
                        roleId,
                        name: r.text,
                        isAdmin: r.isAdmin === true,
                        manuallyAssigned:
                            savedRoles.get(roleId)?.manuallyAssigned ?? true
                    };
                }),
                ...columns
            });

            toast({
                variant: "default",
                title: t("userSaved"),
                description: t("userSavedDescription")
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("accessRoleErrorAdd"),
                description: formatAxiosError(
                    e,
                    t("accessRoleErrorAddDescription")
                )
            });
        } finally {
            setIsSaving(false);
        }
    }

    async function handleGeneralSubmit(e: React.FormEvent) {
        e.preventDefault();

        const isValid = await form.trigger();
        if (!isValid) return;

        const values = form.getValues();

        const willHaveAdminRole = values.roles.some((r) => r.isAdmin === true);

        const isRemovingOwnAdmin =
            sessionUser.userId === user.userId &&
            user.isAdmin &&
            !willHaveAdminRole;

        if (isRemovingOwnAdmin) {
            setConfirmRemoveOwnAdminOpen(true);
            return;
        }

        await executeSave();
    }

    return (
        <SettingsContainer>
            <ConfirmDeleteDialog
                open={confirmRemoveOwnAdminOpen}
                setOpen={setConfirmRemoveOwnAdminOpen}
                title={t("removeOwnAdminRoleConfirmTitle")}
                dialog={
                    <div className="space-y-2">
                        <p>{t("removeOwnAdminRoleConfirmDescription")}</p>
                    </div>
                }
                buttonText={t("removeOwnAdminRoleConfirmButton")}
                string={t("removeOwnAdminRoleConfirmPhrase")}
                onConfirm={executeSave}
            />

            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>{t("general")}</SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("userGeneralSettingsDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>

                <SettingsSectionBody>
                    <SettingsSectionForm>
                        <Form {...form}>
                            <form
                                onSubmit={(e) => void handleGeneralSubmit(e)}
                                className="space-y-4"
                                id="user-general-form"
                            >
                                {user.type !== UserType.Internal ? (
                                    <FormField
                                        control={form.control}
                                        name="roleManagement"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormLabel>
                                                    {t("roleManagement")}
                                                </FormLabel>
                                                <FormControl>
                                                    <DescribedSelect<RoleManagement>
                                                        options={
                                                            roleManagementOptions
                                                        }
                                                        value={field.value}
                                                        onChange={
                                                            field.onChange
                                                        }
                                                        searchPlaceholder={t(
                                                            "roleManagementSearch"
                                                        )}
                                                        emptyMessage={t(
                                                            "roleManagementNotFound"
                                                        )}
                                                    />
                                                </FormControl>
                                                <FormDescription>
                                                    {savedRoleManagement ===
                                                        "idpWithManual" &&
                                                    field.value === "idp"
                                                        ? t(
                                                              "roleManagementManualRolesRemoved"
                                                          )
                                                        : t(
                                                              "roleManagementDescription"
                                                          )}{" "}
                                                    <LearnMoreLink href="/manage/identity-providers/role-management" />
                                                </FormDescription>
                                            </FormItem>
                                        )}
                                    />
                                ) : null}

                                <OrgRolesTagField
                                    form={form}
                                    name="roles"
                                    orgId={orgId as string}
                                    supportsMultipleRolesPerUser={
                                        supportsMultipleRolesPerUser
                                    }
                                    showMultiRolePaywallMessage={
                                        showMultiRolePaywallMessage
                                    }
                                    paywallMessage={paywallMessage}
                                    disabled={roleManagement === "idp"}
                                    lockedIds={
                                        roleManagement === "idpWithManual"
                                            ? syncedRoleIds
                                            : undefined
                                    }
                                    description={rolesDescription}
                                />
                            </form>
                        </Form>
                    </SettingsSectionForm>
                </SettingsSectionBody>

                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        loading={isSaving}
                        disabled={isSaving}
                        form="user-general-form"
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </SettingsContainer>
    );
}

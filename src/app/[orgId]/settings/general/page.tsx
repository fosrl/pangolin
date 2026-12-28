"use client";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import LearnMoreLink from "@app/components/LearnMoreLink";
import { Button } from "@app/components/ui/button";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { toast } from "@app/hooks/useToast";
import {
    useState,
    useTransition,
    useActionState,
    startTransition
} from "react";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { createApiClient } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { formatAxiosError } from "@app/lib/api";
import { AxiosResponse } from "axios";
import { DeleteOrgResponse, ListUserOrgsResponse } from "@server/routers/org";
import { useRouter } from "next/navigation";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSectionDescription,
    SettingsSectionBody,
    SettingsSectionForm,
    SettingsSectionFooter,
    SettingsFormGrid,
    SettingsFormCell
} from "@app/components/Settings";
import { useUserContext } from "@app/hooks/useUserContext";
import { useTranslations } from "next-intl";
import type { OrgContextType } from "@app/contexts/orgContext";
import { SwitchInput } from "@app/components/SwitchInput";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";

// Schema for general organization settings
const GeneralFormSchema = z.object({
    name: z.string(),
    subnet: z.string().optional(),
    settingsEnableGlobalNewtAutoUpdate: z.boolean().optional(),
    approvalEmailsEnabled: z.boolean().optional()
});

export default function GeneralPage() {
    const { org } = useOrgContext();
    return (
        <SettingsContainer>
            <GeneralSectionForm org={org.org} />
            {!org.org.isBillingOrg && <DeleteForm org={org.org} />}
        </SettingsContainer>
    );
}

type SectionFormProps = {
    org: OrgContextType["org"]["org"];
};

function DeleteForm({ org }: SectionFormProps) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const router = useRouter();
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [loadingDelete, startTransition] = useTransition();
    const { user } = useUserContext();

    async function pickNewOrgAndNavigate() {
        try {
            const res = await api.get<AxiosResponse<ListUserOrgsResponse>>(
                `/user/${user.userId}/orgs`
            );

            if (res.status === 200) {
                if (res.data.data.orgs.length > 0) {
                    const orgId = res.data.data.orgs[0].orgId;
                    // go to `/${orgId}/settings`);
                    router.push(`/${orgId}/settings`);
                } else {
                    // go to `/setup`
                    router.push("/setup");
                }
            }
        } catch (err) {
            console.error(err);
            toast({
                variant: "destructive",
                title: t("orgErrorFetch"),
                description: formatAxiosError(err, t("orgErrorFetchMessage"))
            });
        }
    }
    async function deleteOrg() {
        try {
            const res = await api.delete<AxiosResponse<DeleteOrgResponse>>(
                `/org/${org.orgId}`
            );
            toast({
                title: t("orgDeleted"),
                description: t("orgDeletedMessage")
            });
            if (res.status === 200) {
                pickNewOrgAndNavigate();
            }
        } catch (err) {
            console.error(err);
            toast({
                variant: "destructive",
                title: t("orgErrorDelete"),
                description: formatAxiosError(err, t("orgErrorDeleteMessage"))
            });
        }
    }
    return (
        <>
            <ConfirmDeleteDialog
                open={isDeleteModalOpen}
                setOpen={(val) => {
                    setIsDeleteModalOpen(val);
                }}
                dialog={
                    <div className="space-y-2">
                        <p>{t("orgQuestionRemove")}</p>
                        <p>{t("orgMessageRemove")}</p>
                    </div>
                }
                buttonText={t("orgDeleteConfirm")}
                onConfirm={async () => startTransition(deleteOrg)}
                string={org.name || ""}
                title={t("orgDelete")}
            />
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("dangerSection")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("dangerSectionDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionFooter>
                    <Button
                        variant="destructive"
                        onClick={() => setIsDeleteModalOpen(true)}
                        className="flex items-center gap-2"
                        loading={loadingDelete}
                        disabled={loadingDelete}
                    >
                        {t("orgDelete")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </>
    );
}

function GeneralSectionForm({ org }: SectionFormProps) {
    const { updateOrg } = useOrgContext();
    const { env } = useEnvContext();
    const form = useForm({
        resolver: zodResolver(
            GeneralFormSchema.pick({
                name: true,
                subnet: true,
                settingsEnableGlobalNewtAutoUpdate: true,
                approvalEmailsEnabled: true
            })
        ),
        defaultValues: {
            name: org.name,
            subnet: org.subnet || "",
            settingsEnableGlobalNewtAutoUpdate:
                org.settingsEnableGlobalNewtAutoUpdate ?? false,
            approvalEmailsEnabled: org.approvalEmailsEnabled ?? true
        },
        mode: "onChange"
    });
    const t = useTranslations();
    const router = useRouter();
    const { isPaidUser } = usePaidStatus();
    const hasAutoUpdateFeature = isPaidUser(
        tierMatrix[TierFeature.NewtAutoUpdate]
    );

    const [, formAction, loadingSave] = useActionState(performSave, null);
    const api = createApiClient(useEnvContext());

    async function performSave() {
        const isValid = await form.trigger();
        if (!isValid) return;

        const data = form.getValues();

        try {
            const reqData = {
                name: data.name,
                settingsEnableGlobalNewtAutoUpdate:
                    data.settingsEnableGlobalNewtAutoUpdate,
                ...(!env.flags.disableEnterpriseFeatures && {
                    approvalEmailsEnabled: data.approvalEmailsEnabled
                })
            } as any;

            // Update organization
            await api.post(`/org/${org.orgId}`, reqData);

            // Update the org context to reflect the change in the info card
            updateOrg({
                name: data.name,
                settingsEnableGlobalNewtAutoUpdate:
                    data.settingsEnableGlobalNewtAutoUpdate,
                ...(!env.flags.disableEnterpriseFeatures && {
                    approvalEmailsEnabled: data.approvalEmailsEnabled
                })
            });

            toast({
                title: t("orgUpdated"),
                description: t("orgUpdatedDescription")
            });

            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("orgErrorUpdate"),
                description: formatAxiosError(e, t("orgErrorUpdateMessage"))
            });
        }
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>{t("general")}</SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("orgGeneralSettingsDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                startTransition(() => {
                                    formAction();
                                });
                            }}
                            id="org-general-settings-form"
                        >
                            <SettingsFormGrid>
                                <SettingsFormCell span="half">
                                    <FormField
                                        control={form.control}
                                        name="name"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormLabel>
                                                    {t("name")}
                                                </FormLabel>
                                                <FormControl>
                                                    <Input {...field} />
                                                </FormControl>
                                                <FormMessage />
                                                <FormDescription>
                                                    {t("orgDisplayName")}
                                                </FormDescription>
                                            </FormItem>
                                        )}
                                    />
                                </SettingsFormCell>

                                <SettingsFormCell span="full">
                                    <PaidFeaturesAlert
                                        tiers={tierMatrix.newtAutoUpdate}
                                    />
                                </SettingsFormCell>
                                {!env.flags.disableEnterpriseFeatures && (
                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="settingsEnableGlobalNewtAutoUpdate"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormControl>
                                                        <SwitchInput
                                                            id="settings-enable-global-newt-auto-update"
                                                            label={t(
                                                                "newtAutoUpdate"
                                                            )}
                                                            checked={
                                                                field.value
                                                            }
                                                            onCheckedChange={
                                                                field.onChange
                                                            }
                                                            disabled={
                                                                !hasAutoUpdateFeature
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormDescription>
                                                        {t(
                                                            "newtAutoUpdateDescription"
                                                        )}{" "}
                                                        <LearnMoreLink href="/manage/sites/auto-update" />
                                                    </FormDescription>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                )}
                                {!env.flags.disableEnterpriseFeatures && (
                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="approvalEmailsEnabled"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormControl>
                                                        <SwitchInput
                                                            id="approval-emails-enabled"
                                                            label={t(
                                                                "orgApprovalEmailsEnabled"
                                                            )}
                                                            checked={
                                                                field.value
                                                            }
                                                            onCheckedChange={
                                                                field.onChange
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormDescription>
                                                        {t(
                                                            "orgApprovalEmailsDescription"
                                                        )}
                                                    </FormDescription>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                )}
                            </SettingsFormGrid>
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>

            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="org-general-settings-form"
                    loading={loadingSave}
                    disabled={loadingSave}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

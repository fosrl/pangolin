"use client";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { Button } from "@app/components/ui/button";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { toast } from "@app/hooks/useToast";
import {
    useState,
    useRef,
    useActionState,
    startTransition,
    type ComponentRef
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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@/components/ui/select";

import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { createApiClient } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { formatAxiosError } from "@app/lib/api";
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
import { useTranslations } from "next-intl";
import { SwitchInput } from "@app/components/SwitchInput";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import type { OrgContextType } from "@app/contexts/orgContext";
import { tierMatrix } from "@server/lib/billing/tierMatrix";

// Session length options in hours
const SESSION_LENGTH_OPTIONS = [
    { value: null, labelKey: "unenforced" },
    { value: 1, labelKey: "1Hour" },
    { value: 3, labelKey: "3Hours" },
    { value: 6, labelKey: "6Hours" },
    { value: 12, labelKey: "12Hours" },
    { value: 24, labelKey: "1DaySession" },
    { value: 72, labelKey: "3Days" },
    { value: 168, labelKey: "7Days" },
    { value: 336, labelKey: "14Days" },
    { value: 720, labelKey: "30DaysSession" },
    { value: 2160, labelKey: "90DaysSession" },
    { value: 4320, labelKey: "180DaysSession" }
];

// Password expiry options in days - will be translated in component
const PASSWORD_EXPIRY_OPTIONS = [
    { value: null, labelKey: "neverExpire" },
    { value: 1, labelKey: "1Day" },
    { value: 30, labelKey: "30Days" },
    { value: 60, labelKey: "60Days" },
    { value: 90, labelKey: "90Days" },
    { value: 180, labelKey: "180Days" },
    { value: 365, labelKey: "1Year" }
];

// Schema for security organization settings
const SecurityFormSchema = z.object({
    requireTwoFactor: z.boolean().optional(),
    maxSessionLengthHours: z.number().nullable().optional(),
    passwordExpiryDays: z.number().nullable().optional()
});

type SectionFormProps = {
    org: OrgContextType["org"]["org"];
};

export default function SecurityPage() {
    const { org } = useOrgContext();
    const { env } = useEnvContext();
    return (
        <SettingsContainer>
            {!env.flags.disableEnterpriseFeatures && (
                <>
                    <SecuritySettingsSectionForm org={org.org} />
                    <ApprovalEmailsSectionForm org={org.org} />
                </>
            )}
        </SettingsContainer>
    );
}

const ApprovalEmailsFormSchema = z.object({
    approvalEmailsEnabled: z.boolean()
});

// Whether the org's owner and admins get an email for each device or AI app
// approval request.
function ApprovalEmailsSectionForm({ org }: SectionFormProps) {
    const router = useRouter();
    const t = useTranslations();
    const { updateOrg } = useOrgContext();
    const { env } = useEnvContext();
    const api = createApiClient({ env });

    const form = useForm({
        resolver: zodResolver(ApprovalEmailsFormSchema),
        defaultValues: {
            approvalEmailsEnabled: org.approvalEmailsEnabled ?? true
        }
    });

    const [, formAction, loadingSave] = useActionState(performSave, null);

    async function performSave() {
        const isValid = await form.trigger();
        if (!isValid) return;
        const data = form.getValues();
        try {
            await api.post(`/org/${org.orgId}`, data);
            updateOrg(data);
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
                <SettingsSectionTitle>
                    {t("orgApprovalEmails")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("orgApprovalEmailsDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            id="approval-emails-section-form"
                            onSubmit={(e) => {
                                e.preventDefault();
                                startTransition(() => {
                                    formAction();
                                });
                            }}
                        >
                            <SettingsFormGrid>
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
                                                        description={t(
                                                            "orgApprovalEmailsEnabledDescription"
                                                        )}
                                                        checked={field.value}
                                                        onCheckedChange={
                                                            field.onChange
                                                        }
                                                    />
                                                </FormControl>
                                            </FormItem>
                                        )}
                                    />
                                </SettingsFormCell>
                            </SettingsFormGrid>
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="approval-emails-section-form"
                    loading={loadingSave}
                    disabled={loadingSave}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

function SecuritySettingsSectionForm({ org }: SectionFormProps) {
    const router = useRouter();
    const { updateOrg } = useOrgContext();
    const form = useForm({
        resolver: zodResolver(
            SecurityFormSchema.pick({
                requireTwoFactor: true,
                maxSessionLengthHours: true,
                passwordExpiryDays: true
            })
        ),
        defaultValues: {
            requireTwoFactor: org.requireTwoFactor || false,
            maxSessionLengthHours: org.maxSessionLengthHours || null,
            passwordExpiryDays: org.passwordExpiryDays || null
        },
        mode: "onChange"
    });
    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();

    // Track initial security policy values
    const initialSecurityValues = {
        requireTwoFactor: org.requireTwoFactor || false,
        maxSessionLengthHours: org.maxSessionLengthHours || null,
        passwordExpiryDays: org.passwordExpiryDays || null
    };

    const [isSecurityPolicyConfirmOpen, setIsSecurityPolicyConfirmOpen] =
        useState(false);

    // Check if security policies have changed
    const hasSecurityPolicyChanged = () => {
        const currentValues = form.getValues();
        return (
            currentValues.requireTwoFactor !==
                initialSecurityValues.requireTwoFactor ||
            currentValues.maxSessionLengthHours !==
                initialSecurityValues.maxSessionLengthHours ||
            currentValues.passwordExpiryDays !==
                initialSecurityValues.passwordExpiryDays
        );
    };

    const [, formAction, loadingSave] = useActionState(onSubmit, null);
    const api = createApiClient(useEnvContext());

    const formRef = useRef<ComponentRef<"form">>(null);

    async function onSubmit() {
        // Check if security policies have changed
        if (hasSecurityPolicyChanged()) {
            setIsSecurityPolicyConfirmOpen(true);
            return;
        }

        await performSave();
    }

    async function performSave() {
        const isValid = await form.trigger();
        if (!isValid) return;

        const data = form.getValues();

        try {
            const reqData = {
                requireTwoFactor: data.requireTwoFactor || false,
                maxSessionLengthHours: data.maxSessionLengthHours,
                passwordExpiryDays: data.passwordExpiryDays
            } as any;

            // Update organization
            await api.post(`/org/${org.orgId}`, reqData);

            // Update the org context immediately so the dropdowns reflect
            // the saved values without waiting on a re-fetch that could
            // race a lagging read replica
            updateOrg(reqData);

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
        <>
            <ConfirmDeleteDialog
                open={isSecurityPolicyConfirmOpen}
                setOpen={setIsSecurityPolicyConfirmOpen}
                dialog={
                    <div className="space-y-2">
                        <p>{t("securityPolicyChangeDescription")}</p>
                    </div>
                }
                buttonText={t("saveSettings")}
                onConfirm={performSave}
                string={t("securityPolicyChangeConfirmMessage")}
                title={t("securityPolicyChangeWarning")}
                warningText={t("securityPolicyChangeWarningText")}
            />
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("securitySettings")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("securitySettingsDescription")}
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
                                ref={formRef}
                                id="security-settings-section-form"
                            >
                                <SettingsFormGrid>
                                    <SettingsFormCell span="full">
                                        <PaidFeaturesAlert
                                            tiers={
                                                tierMatrix.twoFactorEnforcement
                                            }
                                        />
                                    </SettingsFormCell>

                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="requireTwoFactor"
                                            render={({ field }) => {
                                                const isDisabled = !isPaidUser(
                                                    tierMatrix.twoFactorEnforcement
                                                );

                                                return (
                                                    <FormItem>
                                                        <div className="flex items-center gap-2">
                                                            <FormControl>
                                                                <SwitchInput
                                                                    id="require-two-factor"
                                                                    defaultChecked={
                                                                        field.value ||
                                                                        false
                                                                    }
                                                                    label={t(
                                                                        "requireTwoFactorForAllUsers"
                                                                    )}
                                                                    disabled={
                                                                        isDisabled
                                                                    }
                                                                    onCheckedChange={(
                                                                        val
                                                                    ) => {
                                                                        if (
                                                                            !isDisabled
                                                                        ) {
                                                                            form.setValue(
                                                                                "requireTwoFactor",
                                                                                val
                                                                            );
                                                                        }
                                                                    }}
                                                                />
                                                            </FormControl>
                                                        </div>
                                                        <FormMessage />
                                                        <FormDescription>
                                                            {t(
                                                                "requireTwoFactorDescription"
                                                            )}
                                                        </FormDescription>
                                                    </FormItem>
                                                );
                                            }}
                                        />
                                    </SettingsFormCell>
                                    <SettingsFormCell span="half">
                                        <FormField
                                            control={form.control}
                                            name="maxSessionLengthHours"
                                            render={({ field }) => {
                                                const isDisabled = !isPaidUser(
                                                    tierMatrix.sessionDurationPolicies
                                                );

                                                return (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t(
                                                                "maxSessionLength"
                                                            )}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Select
                                                                value={
                                                                    field.value?.toString() ||
                                                                    "null"
                                                                }
                                                                onValueChange={(
                                                                    value
                                                                ) => {
                                                                    if (
                                                                        !isDisabled
                                                                    ) {
                                                                        const numValue =
                                                                            value ===
                                                                            "null"
                                                                                ? null
                                                                                : parseInt(
                                                                                      value,
                                                                                      10
                                                                                  );
                                                                        form.setValue(
                                                                            "maxSessionLengthHours",
                                                                            numValue
                                                                        );
                                                                    }
                                                                }}
                                                                disabled={
                                                                    isDisabled
                                                                }
                                                            >
                                                                <SelectTrigger>
                                                                    <SelectValue
                                                                        placeholder={t(
                                                                            "selectSessionLength"
                                                                        )}
                                                                    />
                                                                </SelectTrigger>
                                                                <SelectContent>
                                                                    {SESSION_LENGTH_OPTIONS.map(
                                                                        (
                                                                            option
                                                                        ) => (
                                                                            <SelectItem
                                                                                key={
                                                                                    option.value ===
                                                                                    null
                                                                                        ? "null"
                                                                                        : option.value.toString()
                                                                                }
                                                                                value={
                                                                                    option.value ===
                                                                                    null
                                                                                        ? "null"
                                                                                        : option.value.toString()
                                                                                }
                                                                            >
                                                                                {t(
                                                                                    option.labelKey
                                                                                )}
                                                                            </SelectItem>
                                                                        )
                                                                    )}
                                                                </SelectContent>
                                                            </Select>
                                                        </FormControl>
                                                        <FormMessage />
                                                        <FormDescription>
                                                            {t(
                                                                "maxSessionLengthDescription"
                                                            )}
                                                        </FormDescription>
                                                    </FormItem>
                                                );
                                            }}
                                        />
                                    </SettingsFormCell>
                                    <SettingsFormCell span="half">
                                        <FormField
                                            control={form.control}
                                            name="passwordExpiryDays"
                                            render={({ field }) => {
                                                const isDisabled = !isPaidUser(
                                                    tierMatrix.passwordExpirationPolicies
                                                );

                                                return (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t(
                                                                "passwordExpiryDays"
                                                            )}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Select
                                                                value={
                                                                    field.value?.toString() ||
                                                                    "null"
                                                                }
                                                                onValueChange={(
                                                                    value
                                                                ) => {
                                                                    if (
                                                                        !isDisabled
                                                                    ) {
                                                                        const numValue =
                                                                            value ===
                                                                            "null"
                                                                                ? null
                                                                                : parseInt(
                                                                                      value,
                                                                                      10
                                                                                  );
                                                                        form.setValue(
                                                                            "passwordExpiryDays",
                                                                            numValue
                                                                        );
                                                                    }
                                                                }}
                                                                disabled={
                                                                    isDisabled
                                                                }
                                                            >
                                                                <SelectTrigger>
                                                                    <SelectValue
                                                                        placeholder={t(
                                                                            "selectPasswordExpiry"
                                                                        )}
                                                                    />
                                                                </SelectTrigger>
                                                                <SelectContent>
                                                                    {PASSWORD_EXPIRY_OPTIONS.map(
                                                                        (
                                                                            option
                                                                        ) => (
                                                                            <SelectItem
                                                                                key={
                                                                                    option.value ===
                                                                                    null
                                                                                        ? "null"
                                                                                        : option.value.toString()
                                                                                }
                                                                                value={
                                                                                    option.value ===
                                                                                    null
                                                                                        ? "null"
                                                                                        : option.value.toString()
                                                                                }
                                                                            >
                                                                                {t(
                                                                                    option.labelKey
                                                                                )}
                                                                            </SelectItem>
                                                                        )
                                                                    )}
                                                                </SelectContent>
                                                            </Select>
                                                        </FormControl>
                                                        <FormDescription>
                                                            <FormMessage />
                                                            {t(
                                                                "editPasswordExpiryDescription"
                                                            )}
                                                        </FormDescription>
                                                    </FormItem>
                                                );
                                            }}
                                        />
                                    </SettingsFormCell>
                                </SettingsFormGrid>
                            </form>
                        </Form>
                    </SettingsSectionForm>
                </SettingsSectionBody>

                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form="security-settings-section-form"
                        loading={loadingSave}
                        disabled={
                            loadingSave ||
                            !isPaidUser(tierMatrix.twoFactorEnforcement) ||
                            !isPaidUser(tierMatrix.sessionDurationPolicies) ||
                            !isPaidUser(tierMatrix.passwordExpirationPolicies)
                        }
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </>
    );
}

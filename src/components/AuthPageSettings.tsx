"use client";

import CertificateStatus from "@app/components/CertificateStatus";
import DomainPicker from "@app/components/DomainPicker";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import { Button } from "@app/components/ui/button";
import {
    Form,
    FormDescription,
    FormField,
    FormItem,
    FormMessage
} from "@app/components/ui/form";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { finalizeSubdomainSanitize } from "@app/lib/subdomain-utils";
import { zodResolver } from "@hookform/resolvers/zod";
import { build } from "@server/build";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    CreateLoginPageResponse,
    GetLoginPageResponse,
    UpdateLoginPageResponse
} from "@server/routers/loginPage/types";
import type { AxiosResponse } from "axios";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

const CUSTOM_DOMAIN_DOCS_URL =
    "https://docs.pangolin.net/manage/access-control/login-page";

type AuthPageSettingsProps = {
    loginPage: GetLoginPageResponse | null;
};

function AuthPageSettings({
    loginPage: defaultLoginPage
}: AuthPageSettingsProps) {
    const { org } = useOrgContext();
    const orgId = org.org.orgId;
    const api = createApiClient(useEnvContext());
    const router = useRouter();
    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();
    const canEdit = isPaidUser(tierMatrix.loginPageDomain);

    const [loginPage, setLoginPage] = useState(defaultLoginPage);
    const [saving, startSaving] = useTransition();

    const schema = z
        .object({
            enabled: z.boolean(),
            domainId: z.string().optional(),
            subdomain: z.string().optional()
        })
        .refine((data) => !data.enabled || !!data.domainId, {
            path: ["domainId"],
            message: t("authPageDomainRequired")
        });
    type Values = z.infer<typeof schema>;

    function valuesFor(page: GetLoginPageResponse | null): Values {
        return {
            enabled: !!page,
            domainId: page?.domainId ?? undefined,
            subdomain: page?.subdomain ?? undefined
        };
    }

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: valuesFor(loginPage)
    });

    const enabled = useWatch({ control: form.control, name: "enabled" });
    const domainId = useWatch({ control: form.control, name: "domainId" });
    const subdomain = useWatch({ control: form.control, name: "subdomain" });

    const sanitize = (value?: string) =>
        value ? finalizeSubdomainSanitize(value) || null : null;

    // The domain picker reports its initial selection on mount, so compare
    // against the saved values instead of relying on the form's dirty state.
    const domainChanged =
        !!loginPage &&
        (domainId !== (loginPage.domainId ?? undefined) ||
            sanitize(subdomain) !== (loginPage.subdomain ?? null));

    const showCertificate = Boolean(
        (build === "enterprise" || !canEdit) &&
        enabled &&
        loginPage?.domainId &&
        loginPage.fullDomain &&
        !domainChanged
    );

    function onSubmit(values: Values) {
        startSaving(async () => {
            try {
                let saved: GetLoginPageResponse | null = loginPage;
                let removed = false;

                if (!values.enabled) {
                    // Turning the custom domain off removes it.
                    if (loginPage) {
                        await api.delete(
                            `/org/${orgId}/login-page/${loginPage.loginPageId}`
                        );
                        removed = true;
                    }
                    saved = null;
                } else if (loginPage) {
                    if (domainChanged) {
                        const res = await api.post<
                            AxiosResponse<UpdateLoginPageResponse>
                        >(`/org/${orgId}/login-page/${loginPage.loginPageId}`, {
                            domainId: values.domainId,
                            subdomain: sanitize(values.subdomain)
                        });
                        saved = res.data.data;
                    }
                } else {
                    const res = await api.put<
                        AxiosResponse<CreateLoginPageResponse>
                    >(`/org/${orgId}/login-page`, {
                        domainId: values.domainId,
                        subdomain: sanitize(values.subdomain)
                    });
                    saved = res.data.data;
                }

                setLoginPage(saved);
                form.reset(valuesFor(saved));
                router.refresh();
                toast({
                    title: t("success"),
                    description: removed
                        ? t("authPageDomainRemoved")
                        : t("authPageDomainUpdated")
                });
            } catch (e) {
                toast({
                    variant: "destructive",
                    title: t("authPageErrorUpdate"),
                    description: formatAxiosError(
                        e,
                        t("authPageErrorUpdateMessage")
                    )
                });
            }
        });
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>{t("customDomain")}</SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("authPageDomainSectionDescription")}{" "}
                    <a
                        href={CUSTOM_DOMAIN_DOCS_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline inline-flex items-center gap-1"
                    >
                        {t("learnMore")}
                        <ExternalLink className="size-3.5 shrink-0" />
                    </a>
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            id="auth-page-settings-form"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <SettingsFormGrid>
                                <SettingsFormCell span="full">
                                    <PaidFeaturesAlert
                                        tiers={tierMatrix.loginPageDomain}
                                    />
                                </SettingsFormCell>
                                <SettingsFormCell span="full">
                                    <FormField
                                        control={form.control}
                                        name="enabled"
                                        render={({ field }) => (
                                            <FormItem>
                                                <SwitchInput
                                                    id="auth-page-domain-enabled"
                                                    label={t(
                                                        "authPageDomainEnabled"
                                                    )}
                                                    description={t(
                                                        "authPageDomainEnabledDescription"
                                                    )}
                                                    checked={field.value}
                                                    disabled={!canEdit}
                                                    onCheckedChange={
                                                        field.onChange
                                                    }
                                                />
                                            </FormItem>
                                        )}
                                    />
                                </SettingsFormCell>
                                {enabled && (
                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="domainId"
                                            render={() => (
                                                <FormItem>
                                                    <DomainPicker
                                                        key={
                                                            loginPage?.loginPageId ??
                                                            "new"
                                                        }
                                                        orgId={orgId}
                                                        hideFreeDomain={true}
                                                        cols={1}
                                                        defaultDomainId={
                                                            loginPage?.domainId ??
                                                            undefined
                                                        }
                                                        defaultSubdomain={
                                                            loginPage?.subdomain ??
                                                            undefined
                                                        }
                                                        defaultFullDomain={
                                                            loginPage?.fullDomain ??
                                                            undefined
                                                        }
                                                        onDomainChange={(
                                                            res
                                                        ) => {
                                                            form.setValue(
                                                                "domainId",
                                                                res?.domainId,
                                                                {
                                                                    shouldValidate:
                                                                        form
                                                                            .formState
                                                                            .isSubmitted
                                                                }
                                                            );
                                                            form.setValue(
                                                                "subdomain",
                                                                res?.subdomain ??
                                                                    undefined
                                                            );
                                                        }}
                                                    />
                                                    <FormDescription>
                                                        {t(
                                                            "addDomainToEnableCustomAuthPages"
                                                        )}
                                                    </FormDescription>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                        {showCertificate && (
                                            <div className="mt-4">
                                                <CertificateStatus
                                                    orgId={orgId}
                                                    domainId={
                                                        loginPage?.domainId ??
                                                        ""
                                                    }
                                                    fullDomain={
                                                        loginPage?.fullDomain ??
                                                        ""
                                                    }
                                                    showLabel={true}
                                                    polling={true}
                                                />
                                            </div>
                                        )}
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
                    form="auth-page-settings-form"
                    loading={saving}
                    disabled={saving || !canEdit}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

export default AuthPageSettings;

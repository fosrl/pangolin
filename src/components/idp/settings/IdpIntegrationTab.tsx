"use client";

import ApiIntegrationConfigWidget from "@app/components/ApiIntegrationConfigWidget";
import {
    buildGoogleIDPAPIConfig,
    googleDirectorySyncFormFields,
    refineGoogleDirectorySyncFields
} from "@app/components/GoogleIDPAPIConfigFields";
import {
    buildOktaIDPAPIConfig,
    oktaIDPAPIConfigFormFields,
    refineOktaIDPAPIConfigFields
} from "@app/components/OktaIDPAPIConfigFields";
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
import { Form } from "@app/components/ui/form";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { supportsApiIntegration } from "@app/lib/idpApiConfig";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { useSaveIdp } from "./useSaveIdp";

/**
 * "Integration" tab (google/azure/okta): the API integration, read access to the
 * provider's directory for directory sync and groups at sign-in.
 */
export default function IdpIntegrationTab() {
    const t = useTranslations();
    const { idp, variant, apiBase } = useIdpContext();
    const { save, saving } = useSaveIdp();
    const configuredServiceAccountEmail =
        idp.idp.apiConfig?.serviceAccountEmail;
    const configuredOktaClientId = idp.idp.apiConfig?.oktaClientId;

    const schema = z
        .object({
            apiIntegrationEnabled: z.boolean(),
            ...googleDirectorySyncFormFields,
            ...oktaIDPAPIConfigFormFields
        })
        .superRefine((data, ctx) => {
            if (variant === "google") {
                refineGoogleDirectorySyncFields(data, ctx, {
                    // the saved key is kept unless it's replaced or removed
                    keyRequired: !configuredServiceAccountEmail,
                    t
                });
            } else if (variant === "okta") {
                refineOktaIDPAPIConfigFields(data, ctx, {
                    // the saved key is kept unless it's replaced or removed
                    keyRequired: !configuredOktaClientId,
                    t
                });
            }
        });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            apiIntegrationEnabled: idp.idp.apiIntegrationEnabled,
            googleServiceAccountKey: "",
            googleRemoveServiceAccountKey: false,
            googleAdminEmail: idp.idp.apiConfig?.adminEmail ?? "",
            googleCustomerId: idp.idp.apiConfig?.customerId ?? "",
            oktaClientId: configuredOktaClientId ?? "",
            oktaPrivateKey: "",
            oktaRemovePrivateKey: false,
            oktaKeyId: idp.idp.apiConfig?.oktaKeyId ?? ""
        }
    });
    const apiIntegrationEnabled = useWatch({
        control: form.control,
        name: "apiIntegrationEnabled"
    });

    // the tab is only listed for google/azure/okta, this covers opening its URL
    if (!supportsApiIntegration(variant)) {
        return null;
    }

    function apiConfigOf(values: Values) {
        if (variant === "google") {
            return { apiConfig: buildGoogleIDPAPIConfig(values) };
        }
        if (variant === "okta") {
            return { apiConfig: buildOktaIDPAPIConfig(values) };
        }
        return {};
    }

    async function onSubmit(values: Values) {
        const ok = await save({
            apiIntegrationEnabled: values.apiIntegrationEnabled,
            // sync needs the integration
            ...(values.apiIntegrationEnabled
                ? {}
                : { directorySyncEnabled: false }),
            ...apiConfigOf(values)
        });
        if (ok) {
            // the key field goes back to "keep the saved key"
            form.reset({
                ...values,
                googleServiceAccountKey: "",
                googleRemoveServiceAccountKey: false,
                oktaPrivateKey: "",
                oktaRemovePrivateKey: false
            });
        }
    }

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("idpApiIntegration")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("idpApiIntegrationDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <SettingsSectionForm variant="half">
                        <Form {...form}>
                            <form
                                id="idp-integration-form"
                                className="space-y-4"
                                onSubmit={form.handleSubmit(onSubmit)}
                            >
                                <ApiIntegrationConfigWidget
                                    variant={variant}
                                    apiIntegrationEnabled={
                                        apiIntegrationEnabled
                                    }
                                    onApiIntegrationEnabledChange={(checked) =>
                                        form.setValue(
                                            "apiIntegrationEnabled",
                                            checked,
                                            { shouldDirty: true }
                                        )
                                    }
                                    configuredServiceAccountEmail={
                                        configuredServiceAccountEmail
                                    }
                                    configuredOktaClientId={
                                        configuredOktaClientId
                                    }
                                    testApiBase={apiBase}
                                    // tests the values in this form, saved or not
                                    getTestDraft={() => {
                                        const values = form.getValues();
                                        if (!schema.safeParse(values).success) {
                                            void form.trigger();
                                            return null;
                                        }
                                        return apiConfigOf(values);
                                    }}
                                />
                            </form>
                        </Form>
                    </SettingsSectionForm>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form="idp-integration-form"
                        loading={saving}
                        disabled={saving}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </SettingsContainer>
    );
}

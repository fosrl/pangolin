"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import ApiIntegrationConfigWidget from "@app/components/ApiIntegrationConfigWidget";
import {
    buildGoogleIDPAPIConfig,
    googleDirectorySyncFormFields,
    refineGoogleDirectorySyncFields
} from "@app/components/GoogleIDPAPIConfigFields";
import {
    buildJumpcloudIDPAPIConfig,
    jumpcloudAPIFormFields,
    refineJumpcloudAPIFields
} from "@app/components/JumpcloudIDPAPIConfigFields";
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
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { Button } from "@app/components/ui/button";
import { Form } from "@app/components/ui/form";
import { useIdpContext } from "@app/hooks/useIdpContext";
import {
    supportsApiIntegration,
    usesLegacyIdentifier
} from "@app/lib/idpApiConfig";
import { zodResolver } from "@hookform/resolvers/zod";
import { Fingerprint } from "lucide-react";
import { useTranslations } from "next-intl";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { useSaveIdp } from "./useSaveIdp";

/**
 * "Integration" tab (google/azure/jumpcloud/okta): the API integration, read access to the
 * provider's directory for directory sync and groups at sign-in.
 */
export default function IdpIntegrationTab() {
    const t = useTranslations();
    const { idp, variant, apiBase } = useIdpContext();
    const { save, saving } = useSaveIdp();
    const googleServiceAccountEmailConfigured =
        idp.idp.apiConfig?.serviceAccountEmail;
    // the client ID is only stored together with its secret
    const jumpcloudSecretConfigured =
        variant === "jumpcloud" && Boolean(idp.idp.apiConfig?.clientId);
    const oktaClientIdConfigured = idp.idp.apiConfig?.oktaClientId;

    const schema = z
        .object({
            apiIntegrationEnabled: z.boolean(),
            ...googleDirectorySyncFormFields,
            ...jumpcloudAPIFormFields,
            ...oktaIDPAPIConfigFormFields
        })
        .superRefine((data, ctx) => {
            if (variant === "google") {
                refineGoogleDirectorySyncFields(data, ctx, {
                    // the saved key is kept unless it's replaced or removed
                    keyRequired: !googleServiceAccountEmailConfigured,
                    t
                });
            } else if (variant === "okta") {
                refineOktaIDPAPIConfigFields(data, ctx, {
                    // the saved key is kept unless it's replaced or removed
                    keyRequired: !oktaClientIdConfigured,
                    t
                });
            }
            if (variant === "jumpcloud") {
                refineJumpcloudAPIFields(data, ctx, {
                    secretRequired: !jumpcloudSecretConfigured,
                    t
                });
            }
            if (variant === "jumpcloud") {
                refineJumpcloudAPIFields(data, ctx, {
                    secretRequired: !jumpcloudSecretConfigured,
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
            oktaClientId: oktaClientIdConfigured ?? "",
            oktaPrivateKey: "",
            oktaRemovePrivateKey: false,
            oktaKeyId: idp.idp.apiConfig?.oktaKeyId ?? "",
            jumpcloudClientId: idp.idp.apiConfig?.clientId ?? "",
            jumpcloudClientSecret: ""
        }
    });
    const apiIntegrationEnabled = useWatch({
        control: form.control,
        name: "apiIntegrationEnabled"
    });

    // the tab is only listed for google/azure/jumpcloud/okta, this covers opening its URL
    if (!supportsApiIntegration(variant)) {
        return null;
    }

    function apiConfigOf(values: Values) {
        // the fields are hidden while the integration is off: keep what's stored
        if (variant === "google") {
            return { apiConfig: buildGoogleIDPAPIConfig(values) };
        }
        if (variant === "jumpcloud" && values.apiIntegrationEnabled) {
            return { apiConfig: buildJumpcloudIDPAPIConfig(values) };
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
            // the secret fields go back to "keep the saved one"
            form.reset({
                ...values,
                googleServiceAccountKey: "",
                googleRemoveServiceAccountKey: false,
                jumpcloudClientSecret: "",
                oktaPrivateKey: "",
                oktaRemovePrivateKey: false
            });
        }
    }

    // pre-1.28 IdPs identified by email: the migration needs the API integration,
    // so say so while it's off (the banner takes over once it's saved on)
    const offerMigration =
        !idp.idp.apiIntegrationEnabled &&
        usesLegacyIdentifier(variant, idp.idpOidcConfig?.identifierPath);

    return (
        <SettingsContainer>
            {offerMigration && (
                <Alert variant="info">
                    <Fingerprint className="size-4" />
                    <AlertTitle>
                        {t("idpIdentifierMigrationIntegrationHintTitle")}
                    </AlertTitle>
                    <AlertDescription>
                        {t("idpIdentifierMigrationIntegrationHint", {
                            provider: variant === "azure" ? "Azure" : "Google"
                        })}{" "}
                        <LearnMoreLink href="/manage/identity-providers/identifier-migration" />
                    </AlertDescription>
                </Alert>
            )}
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("idpApiIntegration")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("idpApiIntegrationDescription")}{" "}
                        <LearnMoreLink
                            href={`/manage/identity-providers/${variant}#set-up-the-api-integration`}
                        />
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
                                    googleServiceAccountEmailConfigured={
                                        googleServiceAccountEmailConfigured
                                    }
                                    jumpcloudSecretConfigured={
                                        jumpcloudSecretConfigured
                                    }
                                    oktaClientIdConfigured={
                                        oktaClientIdConfigured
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

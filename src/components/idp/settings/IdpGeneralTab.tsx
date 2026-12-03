"use client";

import {
    SettingsContainer,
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
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { useSaveIdp } from "./useSaveIdp";

/** "General" tab: the name and storing login claims (type and redirect URLs are in `IdpInfoCard`). */
export default function IdpGeneralTab() {
    const t = useTranslations();
    const { idp } = useIdpContext();
    const { save, saving } = useSaveIdp();

    const schema = z.object({
        name: z.string().min(2, { message: t("nameMin", { len: 2 }) }),
        storeLoginClaims: z.boolean()
    });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: idp.idp.name,
            storeLoginClaims: idp.idp.storeLoginClaims
        }
    });
    const storeLoginClaims = useWatch({
        control: form.control,
        name: "storeLoginClaims"
    });

    async function onSubmit(values: Values) {
        // turning storing off deletes the claims stored so far (server side)
        const ok = await save({
            name: values.name,
            storeLoginClaims: values.storeLoginClaims
        });
        if (ok) form.reset(values);
    }

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>{t("general")}</SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("idpConnectionGeneralDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <SettingsSectionForm variant="half">
                        <Form {...form}>
                            <form
                                id="idp-general-form"
                                onSubmit={form.handleSubmit(onSubmit)}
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
                                                    <FormDescription>
                                                        {t("idpDisplayName")}
                                                    </FormDescription>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                    <SettingsFormCell
                                        span="full"
                                        className="space-y-2"
                                    >
                                        <SwitchInput
                                            id="idp-store-login-claims"
                                            label={t("idpStoreLoginClaims")}
                                            description={t(
                                                "idpStoreLoginClaimsDescription"
                                            )}
                                            checked={storeLoginClaims}
                                            onCheckedChange={(checked) =>
                                                form.setValue(
                                                    "storeLoginClaims",
                                                    checked,
                                                    { shouldDirty: true }
                                                )
                                            }
                                        />
                                        {idp.idp.storeLoginClaims &&
                                            !storeLoginClaims && (
                                                <p className="text-sm text-muted-foreground">
                                                    {t(
                                                        "idpStoreLoginClaimsOffWarning"
                                                    )}
                                                </p>
                                            )}
                                    </SettingsFormCell>
                                </SettingsFormGrid>
                            </form>
                        </Form>
                    </SettingsSectionForm>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form="idp-general-form"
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

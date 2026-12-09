"use client";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem } from "@/components/ui/form";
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
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useResourceContext } from "@app/hooks/useResourceContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { UpdateResourceResponse } from "@server/routers/resource";
import { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import z from "zod";

const requestLoggingSchema = z.object({
    requestLogging: z.boolean()
});

type RequestLoggingValues = z.infer<typeof requestLoggingSchema>;

export default function ResourceRequestLoggingSection() {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { resource, updateResource } = useResourceContext();

    const [saving, setSaving] = useState(false);

    const form = useForm<RequestLoggingValues>({
        resolver: zodResolver(requestLoggingSchema),
        defaultValues: {
            requestLogging: resource.requestLogging
        }
    });

    async function onSubmit(data: RequestLoggingValues) {
        setSaving(true);
        try {
            const res = await api
                .post<AxiosResponse<UpdateResourceResponse>>(
                    `/resource/${resource.resourceId}`,
                    { requestLogging: data.requestLogging }
                )
                .catch((err) => {
                    toast({
                        variant: "destructive",
                        title: t("settingsErrorUpdate"),
                        description: formatAxiosError(
                            err,
                            t("settingsErrorUpdateDescription")
                        )
                    });
                });

            if (res && res.status === 200) {
                updateResource({ requestLogging: data.requestLogging });
                toast({
                    title: t("settingsUpdated"),
                    description: t("settingsUpdatedDescription")
                });
                router.refresh();
            }
        } finally {
            setSaving(false);
        }
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("resourceRequestLoggingSection")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("resourceRequestLoggingSectionDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>

            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            onSubmit={form.handleSubmit(onSubmit)}
                            id="request-logging-form"
                        >
                            <SettingsFormGrid>
                                <SettingsFormCell span="full">
                                    <FormField
                                        control={form.control}
                                        name="requestLogging"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormControl>
                                                    <SwitchInput
                                                        id="request-logging-toggle"
                                                        label={t(
                                                            "resourceRequestLogging"
                                                        )}
                                                        description={t(
                                                            "resourceRequestLoggingDescription"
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
                    loading={saving}
                    disabled={saving}
                    form="request-logging-form"
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

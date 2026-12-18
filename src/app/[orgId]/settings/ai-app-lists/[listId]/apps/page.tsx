"use client";

import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { Button } from "@app/components/ui/button";
import { CheckboxWithLabel } from "@app/components/ui/checkbox";
import {
    Form,
    FormField,
    FormItem,
    FormMessage
} from "@app/components/ui/form";
import { useAiAppListSettings } from "@app/hooks/useAiAppListSettings";
import {
    AI_APP_CATALOG,
    AI_APP_CATEGORIES,
    aiAppSupportsRegulation
} from "@app/lib/aiAppCatalog";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

const FORM_ID = "ai-app-list-apps-form";

export default function AiAppListAppsPage() {
    const t = useTranslations();
    const { list, save, loading, regulate, disabled } = useAiAppListSettings();

    const schema = useMemo(
        () =>
            z
                .object({ apps: z.array(z.string()) })
                .superRefine((values, ctx) => {
                    if (values.apps.length === 0) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["apps"],
                            message: t("aiAppListAppsRequired")
                        });
                    }
                    if (
                        regulate &&
                        values.apps.some((id) => !aiAppSupportsRegulation(id))
                    ) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["apps"],
                            message: t("aiAppListBlockOnlyAppsSelected")
                        });
                    }
                }),
        [t, regulate]
    );

    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: { apps: list.apps }
    });

    async function onSubmit(values: z.infer<typeof schema>) {
        await save({ apps: values.apps });
    }

    const categoryLabel = (category: string) =>
        category === "desktop"
            ? t("aiAppCategoryDesktop")
            : category === "agent"
              ? t("aiAppCategoryAgent")
              : t("aiAppCategoryBrowser");

    return (
        <SettingsContainer>
            {regulate && <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />}

            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("aiAppListApps")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {regulate
                            ? t("aiAppListAppsRegulateDescription")
                            : t("aiAppListAppsBlockDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <Form {...form}>
                        <form
                            id={FORM_ID}
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <FormField
                                control={form.control}
                                name="apps"
                                render={({ field }) => (
                                    <FormItem>
                                        <div className="grid gap-6 md:grid-cols-3">
                                            {AI_APP_CATEGORIES.map(
                                                (category) => (
                                                    <div
                                                        key={category}
                                                        className="space-y-3"
                                                    >
                                                        <p className="text-sm font-semibold">
                                                            {categoryLabel(
                                                                category
                                                            )}
                                                        </p>
                                                        {AI_APP_CATALOG.filter(
                                                            (app) =>
                                                                app.category ===
                                                                category
                                                        ).map((app) => {
                                                            const blockOnly =
                                                                regulate &&
                                                                !aiAppSupportsRegulation(
                                                                    app.id
                                                                );
                                                            return (
                                                                <CheckboxWithLabel
                                                                    key={app.id}
                                                                    id={`ai-app-${app.id}`}
                                                                    label={
                                                                        blockOnly
                                                                            ? t(
                                                                                  "aiAppBlockOnlyLabel",
                                                                                  {
                                                                                      app: app.name
                                                                                  }
                                                                              )
                                                                            : app.name
                                                                    }
                                                                    disabled={
                                                                        disabled ||
                                                                        blockOnly
                                                                    }
                                                                    checked={field.value.includes(
                                                                        app.id
                                                                    )}
                                                                    onCheckedChange={(
                                                                        checked
                                                                    ) =>
                                                                        field.onChange(
                                                                            checked
                                                                                ? [
                                                                                      ...field.value,
                                                                                      app.id
                                                                                  ]
                                                                                : field.value.filter(
                                                                                      (
                                                                                          id
                                                                                      ) =>
                                                                                          id !==
                                                                                          app.id
                                                                                  )
                                                                        )
                                                                    }
                                                                />
                                                            );
                                                        })}
                                                    </div>
                                                )
                                            )}
                                        </div>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        </form>
                    </Form>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form={FORM_ID}
                        loading={loading}
                        disabled={loading || disabled}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </SettingsContainer>
    );
}

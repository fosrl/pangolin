"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@app/components/ui/button";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormMessage
} from "@app/components/ui/form";
import {
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import LearnMoreLink from "@app/components/LearnMoreLink";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { useSiteContext } from "@app/hooks/useSiteContext";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { useToast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { tierMatrix, TierFeature } from "@server/lib/billing/tierMatrix";

const FixedExitNodeFormSchema = z.object({
    requireFixedExitNode: z.boolean()
});

type FixedExitNodeFormValues = z.infer<typeof FixedExitNodeFormSchema>;

/** Pangolin Cloud only: pin a site to exit nodes whose IP never changes. */
export default function SiteFixedExitNodeSection() {
    const { site, updateSite } = useSiteContext();
    const api = createApiClient(useEnvContext());
    const router = useRouter();
    const t = useTranslations();
    const { toast } = useToast();
    const { isPaidUser } = usePaidStatus();
    const hasFeature = isPaidUser(tierMatrix[TierFeature.FixedExitNodes]);

    const [loading, setLoading] = useState(false);

    const form = useForm({
        resolver: zodResolver(FixedExitNodeFormSchema),
        defaultValues: {
            requireFixedExitNode: site?.requireFixedExitNode ?? false
        }
    });

    async function onSubmit(data: FixedExitNodeFormValues) {
        setLoading(true);
        try {
            await api.post(`/site/${site?.siteId}`, {
                requireFixedExitNode: data.requireFixedExitNode
            });
            updateSite({ requireFixedExitNode: data.requireFixedExitNode });
            toast({
                title: t("siteUpdated"),
                description: t("siteUpdatedDescription")
            });
            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("siteErrorUpdate"),
                description: formatAxiosError(
                    e,
                    t("siteErrorUpdateDescription")
                )
            });
        }
        setLoading(false);
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("siteFixedExitNodeTitle")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("siteFixedExitNodeSectionDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <PaidFeaturesAlert tiers={tierMatrix.fixedExitNodes} />
                    <Form {...form}>
                        <form
                            onSubmit={form.handleSubmit(onSubmit)}
                            className="space-y-6"
                            id="fixed-exit-node-form"
                        >
                            <FormField
                                control={form.control}
                                name="requireFixedExitNode"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormControl>
                                            <SwitchInput
                                                id="require-fixed-exit-node"
                                                label={t(
                                                    "siteFixedExitNodeLabel"
                                                )}
                                                checked={field.value}
                                                onCheckedChange={field.onChange}
                                                // still allow turning it off
                                                disabled={
                                                    !hasFeature && !field.value
                                                }
                                            />
                                        </FormControl>
                                        <FormDescription>
                                            {t("siteFixedExitNodeDescription")}{" "}
                                            <LearnMoreLink href="/manage/sites/fixed-exit-nodes" />
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="fixed-exit-node-form"
                    loading={loading}
                    disabled={
                        loading || (!hasFeature && !site?.requireFixedExitNode)
                    }
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

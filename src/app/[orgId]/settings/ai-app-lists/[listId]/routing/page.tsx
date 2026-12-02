"use client";

import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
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
import { StrategySelect } from "@app/components/StrategySelect";
import { Badge } from "@app/components/ui/badge";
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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { useAiAppListSettings } from "@app/hooks/useAiAppListSettings";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { AI_APP_CATALOG, aiAppSupportsUpstream } from "@app/lib/aiAppCatalog";
import { createApiClient } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { AiAppListRouting } from "@server/routers/aiGovernance/types";
import type { ListAllSiteResourcesByOrgResponse } from "@server/routers/siteResource/listAllSiteResourcesByOrg";
import { useQuery } from "@tanstack/react-query";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

const FORM_ID = "ai-app-list-routing-form";

export default function AiAppListRoutingPage() {
    const t = useTranslations();
    const { orgId } = useParams<{ orgId: string }>();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { list, save, loading, disabled } = useAiAppListSettings();

    const { data: gateways = [] } = useQuery({
        queryKey: ["ORG", orgId, "INFERENCE_SITE_RESOURCES"],
        queryFn: async () => {
            const res = await api.get<
                AxiosResponse<ListAllSiteResourcesByOrgResponse>
            >(`/org/${orgId}/site-resources`, {
                params: { mode: "inference", pageSize: 1000 }
            });
            return res.data.data.siteResources;
        }
    });

    const schema = useMemo(
        () =>
            z
                .object({
                    routing: z.enum(["device", "gateway"]),
                    gatewaySiteResourceId: z.number().nullable()
                })
                .superRefine((values, ctx) => {
                    if (
                        values.routing === "gateway" &&
                        values.gatewaySiteResourceId == null
                    ) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["gatewaySiteResourceId"],
                            message: t("aiAppListGatewayRequired")
                        });
                    }
                }),
        [t]
    );

    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: {
            routing: list.routing,
            gatewaySiteResourceId: list.gatewaySiteResourceId
        }
    });

    const routing = form.watch("routing");

    async function onSubmit(values: z.infer<typeof schema>) {
        await save({
            routing: values.routing,
            gatewaySiteResourceId:
                values.routing === "gateway"
                    ? values.gatewaySiteResourceId
                    : null
        });
    }

    const routingOptions = [
        {
            id: "device" as const,
            title: t("aiAppListRoutingDevice"),
            description: t("aiAppListRoutingDeviceDescription")
        },
        {
            id: "gateway" as const,
            title: t("aiAppListRoutingGateway"),
            description: t("aiAppListRoutingGatewayDescription")
        }
    ];

    return (
        <SettingsContainer>
            <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />

            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("aiAppListRouting")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("aiAppListRoutingDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <SettingsSectionForm variant="half">
                        <Form {...form}>
                            <form
                                id={FORM_ID}
                                onSubmit={form.handleSubmit(onSubmit)}
                            >
                                <SettingsFormGrid>
                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="routing"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <StrategySelect<AiAppListRouting>
                                                        idPrefix="ai-app-list-routing"
                                                        value={field.value}
                                                        options={routingOptions}
                                                        onChange={
                                                            field.onChange
                                                        }
                                                        cols={2}
                                                    />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                    {routing === "gateway" && (
                                        <>
                                            <SettingsFormCell span="half">
                                                <FormField
                                                    control={form.control}
                                                    name="gatewaySiteResourceId"
                                                    render={({ field }) => (
                                                        <FormItem>
                                                            <FormLabel>
                                                                {t(
                                                                    "aiAppListGateway"
                                                                )}
                                                            </FormLabel>
                                                            <Select
                                                                value={
                                                                    field.value !=
                                                                    null
                                                                        ? String(
                                                                              field.value
                                                                          )
                                                                        : undefined
                                                                }
                                                                onValueChange={(
                                                                    v
                                                                ) =>
                                                                    field.onChange(
                                                                        Number(
                                                                            v
                                                                        )
                                                                    )
                                                                }
                                                                disabled={
                                                                    disabled
                                                                }
                                                            >
                                                                <FormControl>
                                                                    <SelectTrigger className="w-full">
                                                                        <SelectValue
                                                                            placeholder={t(
                                                                                "aiAppListGatewayPlaceholder"
                                                                            )}
                                                                        />
                                                                    </SelectTrigger>
                                                                </FormControl>
                                                                <SelectContent>
                                                                    {gateways.map(
                                                                        (g) => (
                                                                            <SelectItem
                                                                                key={
                                                                                    g.siteResourceId
                                                                                }
                                                                                value={String(
                                                                                    g.siteResourceId
                                                                                )}
                                                                            >
                                                                                {
                                                                                    g.name
                                                                                }
                                                                            </SelectItem>
                                                                        )
                                                                    )}
                                                                </SelectContent>
                                                            </Select>
                                                            <FormDescription>
                                                                {t(
                                                                    "aiAppListGatewayDescription"
                                                                )}
                                                            </FormDescription>
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                            </SettingsFormCell>
                                            <SettingsFormCell span="full">
                                                <div className="space-y-2">
                                                    <p className="text-sm font-medium">
                                                        {t(
                                                            "aiAppListGatewayApps"
                                                        )}
                                                    </p>
                                                    <ul className="space-y-1 text-sm">
                                                        {list.apps.map((id) => {
                                                            const app =
                                                                AI_APP_CATALOG.find(
                                                                    (a) =>
                                                                        a.id ===
                                                                        id
                                                                );
                                                            if (!app)
                                                                return null;
                                                            return (
                                                                <li
                                                                    key={id}
                                                                    className="flex items-center gap-2"
                                                                >
                                                                    <span>
                                                                        {
                                                                            app.name
                                                                        }
                                                                    </span>
                                                                    {aiAppSupportsUpstream(
                                                                        id
                                                                    ) ? (
                                                                        <Badge variant="green">
                                                                            {t(
                                                                                "aiAppListGatewaySupported"
                                                                            )}
                                                                        </Badge>
                                                                    ) : (
                                                                        <Badge variant="outline">
                                                                            {t(
                                                                                "aiAppListGatewayComingSoon"
                                                                            )}
                                                                        </Badge>
                                                                    )}
                                                                </li>
                                                            );
                                                        })}
                                                    </ul>
                                                    <p className="text-sm text-muted-foreground">
                                                        {t(
                                                            "aiAppListGatewayAppsDescription"
                                                        )}
                                                    </p>
                                                </div>
                                            </SettingsFormCell>
                                        </>
                                    )}
                                </SettingsFormGrid>
                            </form>
                        </Form>
                    </SettingsSectionForm>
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

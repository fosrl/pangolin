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
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { StrategySelect } from "@app/components/StrategySelect";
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
import { Textarea } from "@app/components/ui/textarea";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    DnsBlockListDetail,
    DnsListType,
    RefreshDnsBlockListResponse
} from "@server/routers/dnsBlocking/types";
import type { AxiosResponse } from "axios";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

type DnsBlockListFormProps = {
    orgId: string;
    // Present when editing an existing list.
    list?: DnsBlockListDetail;
};

type ListSource = "manual" | "url";

export default function DnsBlockListForm({
    orgId,
    list
}: DnsBlockListFormProps) {
    const t = useTranslations();
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const { isPaidUser } = usePaidStatus();
    const [loading, setLoading] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const disabled = !isPaidUser(tierMatrix.dnsBlocking);

    const schema = useMemo(
        () =>
            z
                .object({
                    name: z
                        .string()
                        .trim()
                        .min(1, { message: t("nameRequired") })
                        .max(255),
                    description: z.string().trim().max(1000),
                    listType: z.enum(["block", "allow"]),
                    source: z.enum(["manual", "url"]),
                    sourceUrl: z.string().trim().max(2048),
                    domains: z.string(),
                    showBlockPage: z.boolean()
                })
                .superRefine((values, ctx) => {
                    if (
                        values.source === "url" &&
                        !/^https?:\/\/\S+$/i.test(values.sourceUrl)
                    ) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["sourceUrl"],
                            message: t("dnsListUrlInvalid")
                        });
                    }
                }),
        [t]
    );

    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: list?.name ?? "",
            description: list?.description ?? "",
            listType: list?.listType ?? "block",
            source: list?.sourceUrl ? "url" : "manual",
            sourceUrl: list?.sourceUrl ?? "",
            domains: list?.domains ?? "",
            showBlockPage: list?.showBlockPage ?? false
        }
    });

    const listType = form.watch("listType");
    const source = form.watch("source");

    async function onSubmit(values: z.infer<typeof schema>) {
        setLoading(true);
        try {
            const content =
                values.source === "url"
                    ? { sourceUrl: values.sourceUrl }
                    : { domains: values.domains };
            const common = {
                name: values.name,
                description: values.description || null,
                ...(values.listType === "block"
                    ? { showBlockPage: values.showBlockPage }
                    : {}),
                ...content
            };
            if (list) {
                await api.post(
                    `/org/${orgId}/dns-block-list/${list.dnsBlockListId}`,
                    common
                );
                toast({
                    title: t("success"),
                    description: t("dnsBlockListSaved")
                });
                router.refresh();
            } else {
                await api.put(`/org/${orgId}/dns-block-list`, {
                    ...common,
                    listType: values.listType
                });
                toast({
                    title: t("success"),
                    description: t("dnsBlockListCreated")
                });
                router.push(`/${orgId}/settings/dns-lists`);
            }
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("dnsBlockListErrorSave"),
                description: formatAxiosError(e)
            });
        } finally {
            setLoading(false);
        }
    }

    async function refreshNow() {
        if (!list) return;
        setRefreshing(true);
        try {
            const res = await api.post<
                AxiosResponse<RefreshDnsBlockListResponse>
            >(`/org/${orgId}/dns-block-list/${list.dnsBlockListId}/refresh`);
            const error = res.data.data.lastFetchError;
            if (error) {
                toast({
                    variant: "destructive",
                    title: t("dnsListErrorRefresh"),
                    description: error
                });
            } else {
                toast({
                    title: t("success"),
                    description: t("dnsListRefreshed")
                });
            }
            form.setValue("domains", res.data.data.domains);
            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("dnsListErrorRefresh"),
                description: formatAxiosError(e)
            });
        } finally {
            setRefreshing(false);
        }
    }

    const typeOptions = [
        {
            id: "block" as const,
            title: t("dnsListTypeBlock"),
            description: t("dnsListTypeBlockDescription")
        },
        {
            id: "allow" as const,
            title: t("dnsListTypeAllow"),
            description: t("dnsListTypeAllowDescription")
        }
    ];

    const sourceOptions = [
        {
            id: "manual" as const,
            title: t("dnsListSourceManual"),
            description: t("dnsListSourceManualDescription")
        },
        {
            id: "url" as const,
            title: t("dnsListSourceUrl"),
            description: t("dnsListSourceUrlDescription")
        }
    ];

    return (
        <SettingsContainer>
            <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {list
                            ? t("dnsBlockListEditTitle")
                            : t("dnsBlockListCreateTitle")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {list
                            ? t("dnsBlockListEditDescription")
                            : t("dnsBlockListCreateDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <SettingsSectionForm>
                        <Form {...form}>
                            <form
                                id="dns-block-list-form"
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
                                                        <Input
                                                            autoComplete="off"
                                                            disabled={disabled}
                                                            {...field}
                                                        />
                                                    </FormControl>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                    <SettingsFormCell span="half">
                                        <FormField
                                            control={form.control}
                                            name="description"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t("description")}
                                                    </FormLabel>
                                                    <FormControl>
                                                        <Input
                                                            autoComplete="off"
                                                            disabled={disabled}
                                                            {...field}
                                                        />
                                                    </FormControl>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>

                                    <SettingsFormCell span="full">
                                        <FormField
                                            control={form.control}
                                            name="listType"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t("dnsListType")}
                                                    </FormLabel>
                                                    {list ? (
                                                        <p className="text-sm">
                                                            {list.listType ===
                                                            "allow"
                                                                ? t(
                                                                      "dnsListTypeAllow"
                                                                  )
                                                                : t(
                                                                      "dnsListTypeBlock"
                                                                  )}
                                                        </p>
                                                    ) : (
                                                        <StrategySelect<DnsListType>
                                                            idPrefix="dns-list-type"
                                                            value={field.value}
                                                            options={
                                                                typeOptions
                                                            }
                                                            onChange={
                                                                field.onChange
                                                            }
                                                            cols={2}
                                                        />
                                                    )}
                                                    <FormDescription>
                                                        {t("dnsListTypeFixed")}
                                                    </FormDescription>
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>

                                    {listType === "block" && (
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="showBlockPage"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormControl>
                                                            <SwitchInput
                                                                id="showBlockPage"
                                                                label={t(
                                                                    "dnsBlockListShowBlockPage"
                                                                )}
                                                                description={t(
                                                                    "dnsBlockListShowBlockPageDescription"
                                                                )}
                                                                checked={
                                                                    field.value
                                                                }
                                                                onCheckedChange={
                                                                    field.onChange
                                                                }
                                                                disabled={
                                                                    disabled
                                                                }
                                                            />
                                                        </FormControl>
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>
                                    )}

                                    {!list && (
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="source"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("dnsListSource")}
                                                        </FormLabel>
                                                        <StrategySelect<ListSource>
                                                            idPrefix="dns-list-source"
                                                            value={field.value}
                                                            options={
                                                                sourceOptions
                                                            }
                                                            onChange={
                                                                field.onChange
                                                            }
                                                            cols={2}
                                                        />
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>
                                    )}

                                    {source === "url" && (
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="sourceUrl"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("dnsListUrl")}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Input
                                                                autoComplete="off"
                                                                placeholder={t(
                                                                    "dnsListUrlPlaceholder"
                                                                )}
                                                                disabled={
                                                                    disabled
                                                                }
                                                                {...field}
                                                            />
                                                        </FormControl>
                                                        <FormDescription>
                                                            {t(
                                                                "dnsListUrlDescription"
                                                            )}
                                                        </FormDescription>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>
                                    )}

                                    {list?.sourceUrl && (
                                        <SettingsFormCell span="full">
                                            <RemoteListStatus
                                                list={list}
                                                refreshing={refreshing}
                                                disabled={disabled}
                                                onRefresh={refreshNow}
                                            />
                                        </SettingsFormCell>
                                    )}

                                    {(source === "manual" || list) && (
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="domains"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t(
                                                                "dnsBlockListDomains"
                                                            )}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Textarea
                                                                rows={14}
                                                                className="font-mono text-sm"
                                                                spellCheck={
                                                                    false
                                                                }
                                                                placeholder={t(
                                                                    "dnsBlockListDomainsPlaceholder"
                                                                )}
                                                                disabled={
                                                                    disabled
                                                                }
                                                                readOnly={
                                                                    source ===
                                                                    "url"
                                                                }
                                                                {...field}
                                                            />
                                                        </FormControl>
                                                        <FormDescription>
                                                            {source === "url"
                                                                ? t(
                                                                      "dnsListRemoteDomainsDescription"
                                                                  )
                                                                : listType ===
                                                                    "allow"
                                                                  ? t(
                                                                        "dnsAllowListDomainsDescription"
                                                                    )
                                                                  : t(
                                                                        "dnsBlockListDomainsDescription"
                                                                    )}
                                                        </FormDescription>
                                                        {list &&
                                                            source ===
                                                                "manual" &&
                                                            list.skippedLines >
                                                                0 && (
                                                                <p className="text-sm text-muted-foreground">
                                                                    {t(
                                                                        "dnsListSkippedLines",
                                                                        {
                                                                            count: list.skippedLines
                                                                        }
                                                                    )}
                                                                </p>
                                                            )}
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
                        form="dns-block-list-form"
                        loading={loading}
                        disabled={loading || refreshing || disabled}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>
        </SettingsContainer>
    );
}

function RemoteListStatus({
    list,
    refreshing,
    disabled,
    onRefresh
}: {
    list: DnsBlockListDetail;
    refreshing: boolean;
    disabled: boolean;
    onRefresh: () => void;
}) {
    const t = useTranslations();

    return (
        <div className="flex flex-col gap-3 rounded-lg border p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                    <span>
                        {list.lastFetchedAt
                            ? t("dnsListLastFetched", {
                                  time: new Date(
                                      list.lastFetchedAt * 1000
                                  ).toLocaleString()
                              })
                            : t("dnsListNeverFetched")}
                    </span>
                    <span className="text-muted-foreground">
                        {t("dnsBlockListDomainCount", {
                            count: list.domainCount
                        })}
                        {list.skippedLines > 0 &&
                            ` · ${t("dnsListSkippedLines", {
                                count: list.skippedLines
                            })}`}
                    </span>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    onClick={onRefresh}
                    loading={refreshing}
                    disabled={refreshing || disabled}
                    className="gap-2"
                >
                    {!refreshing && <RefreshCw className="size-4" />}
                    {t("dnsListRefresh")}
                </Button>
            </div>
            {list.lastFetchError && (
                <div className="flex items-start gap-2 text-red-500">
                    <AlertTriangle className="mt-0.5 size-4 flex-none" />
                    <span>
                        {t("dnsListFetchError", {
                            error: list.lastFetchError
                        })}
                    </span>
                </div>
            )}
        </div>
    );
}

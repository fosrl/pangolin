"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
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
import { Timestamp } from "@app/components/Timestamp";
import { Alert, AlertDescription } from "@app/components/ui/alert";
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
    CreateDnsBlockListResponse,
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

const FORM_ID = "dns-block-list-form";

export default function DnsBlockListForm({
    orgId,
    list
}: DnsBlockListFormProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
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
                const res = await api.put<
                    AxiosResponse<CreateDnsBlockListResponse>
                >(`/org/${orgId}/dns-block-list`, {
                    ...common,
                    listType: values.listType
                });
                toast({
                    title: t("success"),
                    description: t("dnsBlockListCreated")
                });
                router.push(
                    `/${orgId}/settings/dns-lists/${res.data.data.dnsBlockListId}`
                );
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
            title: t("dnsListSourceCustom"),
            description: t("dnsListSourceManualDescription")
        },
        {
            id: "url" as const,
            title: t("dnsListSourceUrl"),
            description: t("dnsListSourceUrlDescription")
        }
    ];

    const nameFields = (
        <>
            <SettingsFormCell span="half">
                <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("name")}</FormLabel>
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
                            <FormLabel>{t("description")}</FormLabel>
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
        </>
    );

    const typeField = (
        <SettingsFormCell span="full">
            <FormField
                control={form.control}
                name="listType"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("dnsListType")}</FormLabel>
                        <StrategySelect<DnsListType>
                            idPrefix="dns-list-type"
                            value={field.value}
                            options={typeOptions}
                            onChange={field.onChange}
                            cols={2}
                        />
                        <FormDescription>
                            {t("dnsListTypeFixed")}
                        </FormDescription>
                    </FormItem>
                )}
            />
        </SettingsFormCell>
    );

    const blockPageField =
        listType === "block" ? (
            <SettingsFormCell span="full">
                <FormField
                    control={form.control}
                    name="showBlockPage"
                    render={({ field }) => (
                        <FormItem>
                            <FormControl>
                                <SwitchInput
                                    id="showBlockPage"
                                    label={t("dnsBlockListShowBlockPage")}
                                    description={t(
                                        "dnsBlockListShowBlockPageDescription"
                                    )}
                                    checked={field.value}
                                    onCheckedChange={field.onChange}
                                    disabled={disabled}
                                />
                            </FormControl>
                        </FormItem>
                    )}
                />
            </SettingsFormCell>
        ) : null;

    const sourceField = (
        <SettingsFormCell span="full">
            <FormField
                control={form.control}
                name="source"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("dnsListSource")}</FormLabel>
                        <StrategySelect<ListSource>
                            idPrefix="dns-list-source"
                            value={field.value}
                            options={sourceOptions}
                            onChange={field.onChange}
                            cols={2}
                        />
                    </FormItem>
                )}
            />
        </SettingsFormCell>
    );

    const urlField =
        source === "url" ? (
            <SettingsFormCell span="full">
                <FormField
                    control={form.control}
                    name="sourceUrl"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("dnsListUrl")}</FormLabel>
                            <FormControl>
                                <Input
                                    autoComplete="off"
                                    placeholder={t("dnsListUrlPlaceholder")}
                                    disabled={disabled}
                                    {...field}
                                />
                            </FormControl>
                            <FormDescription>
                                {t("dnsListUrlDescription", {
                                    max: env.server.dnsListMaxDomains
                                })}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />
            </SettingsFormCell>
        ) : null;

    // A new remote list has nothing to show until it is fetched.
    const domainsField =
        source === "manual" || list ? (
            <SettingsFormCell span="full">
                <FormField
                    control={form.control}
                    name="domains"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("dnsBlockListDomains")}</FormLabel>
                            <FormControl>
                                <Textarea
                                    rows={14}
                                    className="font-mono text-sm"
                                    spellCheck={false}
                                    placeholder={t(
                                        "dnsBlockListDomainsPlaceholder"
                                    )}
                                    disabled={disabled}
                                    readOnly={source === "url"}
                                    {...field}
                                />
                            </FormControl>
                            <FormDescription>
                                {source === "url"
                                    ? t("dnsListRemoteDomainsDescription")
                                    : listType === "allow"
                                      ? t("dnsAllowListDomainsDescription")
                                      : t("dnsBlockListDomainsDescription")}
                            </FormDescription>
                            {list && list.skippedLines > 0 && (
                                <p className="text-sm text-muted-foreground">
                                    {t("dnsListSkippedLines", {
                                        count: list.skippedLines
                                    })}
                                </p>
                            )}
                            <FormMessage />
                        </FormItem>
                    )}
                />
            </SettingsFormCell>
        ) : null;

    if (list) {
        return (
            <SettingsContainer>
                <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />
                <DnsListInfoCard
                    list={list}
                    refreshing={refreshing}
                    disabled={disabled}
                    onRefresh={refreshNow}
                />
                <SettingsSection>
                    <SettingsSectionHeader>
                        <SettingsSectionTitle>
                            {t("dnsBlockListEditTitle")}
                        </SettingsSectionTitle>
                        <SettingsSectionDescription>
                            {t("dnsBlockListEditDescription")}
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
                                        {nameFields}
                                        {blockPageField}
                                        {urlField}
                                        {domainsField}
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
                            disabled={loading || refreshing || disabled}
                        >
                            {t("saveSettings")}
                        </Button>
                    </SettingsSectionFooter>
                </SettingsSection>
            </SettingsContainer>
        );
    }

    return (
        <Form {...form}>
            <form id={FORM_ID} onSubmit={form.handleSubmit(onSubmit)}>
                <SettingsContainer>
                    <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />
                    <SettingsSection>
                        <SettingsSectionHeader>
                            <SettingsSectionTitle>
                                {t("general")}
                            </SettingsSectionTitle>
                            <SettingsSectionDescription>
                                {t("dnsListGeneralDescription")}
                            </SettingsSectionDescription>
                        </SettingsSectionHeader>
                        <SettingsSectionBody>
                            <SettingsSectionForm variant="half">
                                <SettingsFormGrid>
                                    {nameFields}
                                    {typeField}
                                    {blockPageField}
                                </SettingsFormGrid>
                            </SettingsSectionForm>
                        </SettingsSectionBody>
                    </SettingsSection>

                    <SettingsSection>
                        <SettingsSectionHeader>
                            <SettingsSectionTitle>
                                {t("dnsListSource")}
                            </SettingsSectionTitle>
                            <SettingsSectionDescription>
                                {t("dnsListSourceSectionDescription")}
                            </SettingsSectionDescription>
                        </SettingsSectionHeader>
                        <SettingsSectionBody>
                            <SettingsSectionForm variant="half">
                                <SettingsFormGrid>
                                    {sourceField}
                                    {urlField}
                                    {domainsField}
                                </SettingsFormGrid>
                            </SettingsSectionForm>
                        </SettingsSectionBody>
                    </SettingsSection>
                </SettingsContainer>

                <div className="flex justify-end space-x-2 mt-8">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() =>
                            router.push(`/${orgId}/settings/dns-lists`)
                        }
                    >
                        {t("cancel")}
                    </Button>
                    <Button
                        type="submit"
                        loading={loading}
                        disabled={loading || disabled}
                    >
                        {t("create")}
                    </Button>
                </div>
            </form>
        </Form>
    );
}

function DnsListInfoCard({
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
    const remote = !!list.sourceUrl;

    return (
        <Alert>
            <AlertDescription className="space-y-3">
                <InfoSections cols={remote ? 4 : 3}>
                    <InfoSection>
                        <InfoSectionTitle>{t("dnsListType")}</InfoSectionTitle>
                        <InfoSectionContent>
                            {list.listType === "allow"
                                ? t("dnsListTypeAllow")
                                : t("dnsListTypeBlock")}
                        </InfoSectionContent>
                    </InfoSection>
                    <InfoSection>
                        <InfoSectionTitle>
                            {t("dnsListSource")}
                        </InfoSectionTitle>
                        <InfoSectionContent>
                            {list.sourceUrl ? (
                                <CopyToClipboard
                                    text={list.sourceUrl}
                                    isLink={true}
                                />
                            ) : (
                                t("dnsListSourceCustom")
                            )}
                        </InfoSectionContent>
                    </InfoSection>
                    <InfoSection>
                        <InfoSectionTitle>
                            {t("dnsBlockListDomains")}
                        </InfoSectionTitle>
                        <InfoSectionContent>
                            {t("dnsBlockListDomainCount", {
                                count: list.domainCount
                            })}
                        </InfoSectionContent>
                    </InfoSection>
                    {remote && (
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("dnsListLastFetched")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                <span className="inline-flex items-center gap-2">
                                    <Timestamp
                                        value={list.lastFetchedAt}
                                        unit="s"
                                        fallback={t("dnsListNeverFetched")}
                                    />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 gap-1.5 px-2"
                                        onClick={onRefresh}
                                        loading={refreshing}
                                        disabled={refreshing || disabled}
                                    >
                                        {!refreshing && (
                                            <RefreshCw className="size-3.5" />
                                        )}
                                        {t("dnsListRefresh")}
                                    </Button>
                                </span>
                            </InfoSectionContent>
                        </InfoSection>
                    )}
                </InfoSections>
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
            </AlertDescription>
        </Alert>
    );
}

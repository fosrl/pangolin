"use client";

import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import {
    SettingsGroupCredenza,
    SettingsSummaryGroup
} from "@app/components/SettingsSummaryGroup";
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
import { useOrgContext } from "@app/hooks/useOrgContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { fillBlockPageText } from "@app/lib/dnsBlockPage";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    DNS_BLOCK_PAGE_CONTACT_MAX,
    DNS_BLOCK_PAGE_MESSAGE_MAX,
    DNS_BLOCK_PAGE_TITLE_MAX,
    type DnsBlockPageValues
} from "@server/routers/dnsBlocking/types";
import { ExternalLink, ShieldBan } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

type DnsBlockPageFormProps = {
    orgId: string;
    values: DnsBlockPageValues | null;
};

type PageValues = { title: string; message: string; contact: string };
type SectionKey = "text" | "contact";

const PREVIEW_DOMAIN = "example.com";
const PLACEHOLDER_PAGE_DOCS_URL =
    "https://docs.pangolin.net/manage/internet-security/dns-filtering/placeholder-page";

export default function DnsBlockPageForm({
    orgId,
    values: savedValues
}: DnsBlockPageFormProps) {
    const t = useTranslations();
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const { org } = useOrgContext();
    const { isPaidUser } = usePaidStatus();
    const disabled = !isPaidUser(tierMatrix.dnsBlocking);

    const [values, setValues] = useState<PageValues>({
        title: savedValues?.title ?? "",
        message: savedValues?.message ?? "",
        contact: savedValues?.contact ?? ""
    });
    const [editing, setEditing] = useState<SectionKey | null>(null);
    const [saving, startSaving] = useTransition();

    // The default wording, with the placeholders left in so admins can see
    // where they go.
    const defaultTitle = t("dnsBlockPageDefaultTitle");
    const defaultMessage = t("dnsBlockPageDefaultMessage", {
        domain: "{{domain}}",
        orgName: "{{orgName}}"
    });
    const vars = { domain: PREVIEW_DOMAIN, orgName: org.org.name };

    function apply(changes: Partial<PageValues>) {
        setValues((v) => ({ ...v, ...changes }));
        setEditing(null);
    }

    function orDefault(value: string, fallback: string): ReactNode {
        return value ? (
            <span className="block max-w-sm line-clamp-3 whitespace-pre-line break-words">
                {value}
            </span>
        ) : (
            <span className="block max-w-sm text-muted-foreground line-clamp-3">
                {t("dnsBlockPageUsingDefault", { text: fallback })}
            </span>
        );
    }

    function onSave() {
        startSaving(async () => {
            try {
                await api.post(`/org/${orgId}/dns-block-page`, {
                    title: values.title || null,
                    message: values.message || null,
                    contact: values.contact || null
                });
                toast({
                    title: t("success"),
                    description: t("dnsBlockPageSaved")
                });
                router.refresh();
            } catch (e) {
                toast({
                    variant: "destructive",
                    title: t("dnsBlockPageErrorSave"),
                    description: formatAxiosError(e)
                });
            }
        });
    }

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("dnsBlockPageTitle")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("dnsBlockPageDescription")}{" "}
                        <a
                            href={PLACEHOLDER_PAGE_DOCS_URL}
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
                    <div className="flex flex-col gap-6">
                        <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />

                        <SettingsSummaryGroup
                            title={t("dnsBlockPageSectionText")}
                            description={t(
                                "dnsBlockPageSectionTextDescription"
                            )}
                            disabled={disabled}
                            onEdit={() => setEditing("text")}
                            rows={[
                                {
                                    label: t("dnsBlockPageFieldTitle"),
                                    value: orDefault(values.title, defaultTitle)
                                },
                                {
                                    label: t("dnsBlockPageFieldMessage"),
                                    value: orDefault(
                                        values.message,
                                        defaultMessage
                                    )
                                }
                            ]}
                        />

                        <SettingsSummaryGroup
                            title={t("dnsBlockPageFieldContact")}
                            description={t(
                                "dnsBlockPageFieldContactDescription"
                            )}
                            disabled={disabled}
                            onEdit={() => setEditing("contact")}
                            rows={[
                                {
                                    label: t("dnsBlockPageFieldContact"),
                                    value: values.contact ? (
                                        <span className="block max-w-sm line-clamp-3 whitespace-pre-line break-words">
                                            {values.contact}
                                        </span>
                                    ) : (
                                        <span className="text-muted-foreground">
                                            {t("dnsBlockPageContactNone")}
                                        </span>
                                    )
                                }
                            ]}
                        />

                        <div className="flex flex-col gap-2">
                            <SettingsSubsectionHeader>
                                <SettingsSubsectionTitle>
                                    {t("dnsBlockPagePreview")}
                                </SettingsSubsectionTitle>
                                <SettingsSubsectionDescription>
                                    {t("dnsBlockPagePreviewDescription", {
                                        domain: PREVIEW_DOMAIN
                                    })}
                                </SettingsSubsectionDescription>
                            </SettingsSubsectionHeader>
                            <div className="max-w-md rounded-md border p-6 space-y-3">
                                <div className="flex items-center gap-2">
                                    <ShieldBan className="h-5 w-5 text-destructive" />
                                    <h3 className="font-semibold">
                                        {values.title
                                            ? fillBlockPageText(
                                                  values.title,
                                                  vars
                                              )
                                            : defaultTitle}
                                    </h3>
                                </div>
                                <p className="text-sm whitespace-pre-line">
                                    {values.message
                                        ? fillBlockPageText(
                                              values.message,
                                              vars
                                          )
                                        : t("dnsBlockPageDefaultMessage", vars)}
                                </p>
                                {values.contact && (
                                    <p className="text-sm text-muted-foreground whitespace-pre-line">
                                        {fillBlockPageText(
                                            values.contact,
                                            vars
                                        )}
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="button"
                        onClick={onSave}
                        loading={saving}
                        disabled={saving || disabled}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>

            {editing === "text" && (
                <PageTextCredenza
                    values={values}
                    defaultTitle={defaultTitle}
                    defaultMessage={defaultMessage}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "contact" && (
                <ContactCredenza
                    values={values}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
        </SettingsContainer>
    );
}

type SectionCredenzaProps = {
    values: PageValues;
    onApply: (changes: Partial<PageValues>) => void;
    onClose: () => void;
};

function PageTextCredenza({
    values,
    defaultTitle,
    defaultMessage,
    onApply,
    onClose
}: SectionCredenzaProps & { defaultTitle: string; defaultMessage: string }) {
    const t = useTranslations();

    const schema = z.object({
        title: z.string().trim().max(DNS_BLOCK_PAGE_TITLE_MAX),
        message: z.string().trim().max(DNS_BLOCK_PAGE_MESSAGE_MAX)
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: { title: values.title, message: values.message }
    });

    const formId = "dns-block-page-text-form";

    return (
        <SettingsGroupCredenza
            formId={formId}
            title={t("dnsBlockPageSectionText")}
            description={t("dnsBlockPageSectionTextDescription")}
            docsUrl={PLACEHOLDER_PAGE_DOCS_URL}
            onClose={onClose}
        >
            <Form {...form}>
                <form
                    id={formId}
                    className="space-y-6"
                    onSubmit={form.handleSubmit(onApply)}
                >
                    <FormField
                        control={form.control}
                        name="title"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {t("dnsBlockPageFieldTitle")}
                                </FormLabel>
                                <FormControl>
                                    <Input
                                        autoComplete="off"
                                        placeholder={defaultTitle}
                                        {...field}
                                    />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="message"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {t("dnsBlockPageFieldMessage")}
                                </FormLabel>
                                <FormControl>
                                    <Textarea
                                        rows={4}
                                        placeholder={defaultMessage}
                                        {...field}
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t("dnsBlockPageFieldMessageDescription", {
                                        domain: "{{domain}}",
                                        orgName: "{{orgName}}"
                                    })}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </form>
            </Form>
        </SettingsGroupCredenza>
    );
}

function ContactCredenza({ values, onApply, onClose }: SectionCredenzaProps) {
    const t = useTranslations();

    const schema = z.object({
        contact: z.string().trim().max(DNS_BLOCK_PAGE_CONTACT_MAX)
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: { contact: values.contact }
    });

    const formId = "dns-block-page-contact-form";

    return (
        <SettingsGroupCredenza
            formId={formId}
            title={t("dnsBlockPageFieldContact")}
            description={t("dnsBlockPageFieldContactDescription")}
            docsUrl={PLACEHOLDER_PAGE_DOCS_URL}
            onClose={onClose}
        >
            <Form {...form}>
                <form id={formId} onSubmit={form.handleSubmit(onApply)}>
                    <FormField
                        control={form.control}
                        name="contact"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {t("dnsBlockPageFieldContact")}
                                </FormLabel>
                                <FormControl>
                                    <Textarea
                                        rows={3}
                                        placeholder={t(
                                            "dnsBlockPageFieldContactPlaceholder"
                                        )}
                                        {...field}
                                    />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </form>
            </Form>
        </SettingsGroupCredenza>
    );
}

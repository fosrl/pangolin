"use client";

import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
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
import {
    SettingsGroupCredenza,
    SettingsSummaryGroup
} from "@app/components/SettingsSummaryGroup";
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
import { build } from "@server/build";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { GetLoginPageBrandingResponse } from "@server/routers/loginPage/types";
import { ExternalLink, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

const BRANDING_DOCS_URL = "https://docs.pangolin.net/manage/branding";

export type AuthPageCustomizationProps = {
    orgId: string;
    branding: GetLoginPageBrandingResponse | null;
};

type BrandingValues = {
    enabled: boolean;
    logoUrl: string;
    logoWidth: number;
    logoHeight: number;
    orgTitle: string;
    orgSubtitle: string;
    resourceTitle: string;
    resourceSubtitle: string;
    primaryColor: string;
    customCss: string;
};

type SectionKey = "appearance" | "orgPage" | "resourcePage" | "customCss";

function toValues(
    branding: GetLoginPageBrandingResponse | null
): BrandingValues {
    return {
        enabled: branding?.enabled ?? false,
        logoUrl: branding?.logoUrl ?? "",
        logoWidth: branding?.logoWidth ?? 100,
        logoHeight: branding?.logoHeight ?? 100,
        orgTitle: branding?.orgTitle ?? `Log in to {{orgName}}`,
        orgSubtitle: branding?.orgSubtitle ?? `Log in to {{orgName}}`,
        resourceTitle:
            branding?.resourceTitle ??
            `Authenticate to Access {{resourceName}}`,
        resourceSubtitle:
            branding?.resourceSubtitle ??
            `Choose your preferred authentication method for {{resourceName}}`,
        primaryColor: branding?.primaryColor ?? `#f36117`, // default pangolin primary color
        customCss: branding?.customCss ?? ""
    };
}

export default function AuthPageBrandingForm({
    orgId,
    branding
}: AuthPageCustomizationProps) {
    const env = useEnvContext();
    const api = createApiClient(env);
    const router = useRouter();
    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();
    const canEdit = isPaidUser(tierMatrix.loginPageBranding);

    const [values, setValues] = useState<BrandingValues>(() =>
        toValues(branding)
    );
    const [editing, setEditing] = useState<SectionKey | null>(null);
    const [confirmReset, setConfirmReset] = useState(false);
    const [saving, startSaving] = useTransition();

    const showOrgPage =
        build === "saas" || env.env.app.identityProviderMode === "org";
    const showCustomCss = build === "enterprise";
    const groupsDisabled = !canEdit || !values.enabled;

    function apply(changes: Partial<BrandingValues>) {
        setValues((v) => ({ ...v, ...changes }));
        setEditing(null);
    }

    function notSet(value: string) {
        return value.trim() ? value : t("brandingNotSet");
    }

    async function save(next: BrandingValues, successMessage: string) {
        try {
            await api.put(`/org/${orgId}/login-page-branding`, {
                ...next,
                primaryColor: next.primaryColor || undefined
            });
            router.refresh();
            toast({ title: t("success"), description: successMessage });
        } catch (error) {
            toast({
                variant: "destructive",
                title: t("authPageErrorUpdate"),
                description: formatAxiosError(
                    error,
                    t("authPageErrorUpdateMessage")
                )
            });
            throw error;
        }
    }

    function onSave() {
        startSaving(() =>
            save(values, t("authPageBrandingUpdated")).catch(() => {})
        );
    }

    // Puts the default values back and saves them, keeping the on/off state.
    async function onResetToDefaults() {
        const defaults = { ...toValues(null), enabled: values.enabled };
        await save(defaults, t("authPageBrandingResetDone"));
        setValues(defaults);
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("authPageBranding")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("authPageBrandingDescription")} <DocsLink />
                </SettingsSectionDescription>
            </SettingsSectionHeader>

            <SettingsSectionBody>
                <SettingsSectionForm>
                    <SettingsFormGrid>
                        <SettingsFormCell span="full">
                            <PaidFeaturesAlert
                                tiers={tierMatrix.loginPageBranding}
                            />
                        </SettingsFormCell>
                        <SettingsFormCell span="full">
                            <div className="space-y-6">
                                <SwitchInput
                                    id="auth-page-branding-enabled"
                                    label={t("authPageBrandingEnabled")}
                                    description={t(
                                        "authPageBrandingEnabledDescription"
                                    )}
                                    checked={values.enabled}
                                    disabled={!canEdit}
                                    onCheckedChange={(enabled) =>
                                        setValues((v) => ({ ...v, enabled }))
                                    }
                                />

                                <div className="flex flex-col gap-6">
                                    <SettingsSummaryGroup
                                        title={t("brandingSectionAppearance")}
                                        description={t(
                                            "brandingSectionAppearanceDescription"
                                        )}
                                        disabled={groupsDisabled}
                                        onEdit={() => setEditing("appearance")}
                                        rows={[
                                            {
                                                label: t(
                                                    "brandingPrimaryColor"
                                                ),
                                                value: (
                                                    <span className="inline-flex items-center gap-2">
                                                        <span
                                                            className="size-3.5 rounded-sm border"
                                                            style={{
                                                                backgroundColor:
                                                                    values.primaryColor
                                                            }}
                                                        />
                                                        {values.primaryColor}
                                                    </span>
                                                )
                                            },
                                            {
                                                label: t("brandingLogo"),
                                                value: (
                                                    <span className="break-all">
                                                        {notSet(values.logoUrl)}
                                                    </span>
                                                )
                                            },
                                            {
                                                label: t("brandingLogoSize"),
                                                value: t(
                                                    "brandingLogoSizeValue",
                                                    {
                                                        width: values.logoWidth,
                                                        height: values.logoHeight
                                                    }
                                                )
                                            }
                                        ]}
                                    />

                                    {showOrgPage && (
                                        <SettingsSummaryGroup
                                            title={t(
                                                "organizationLoginPageTitle"
                                            )}
                                            description={t(
                                                "organizationLoginPageDescription"
                                            )}
                                            disabled={groupsDisabled}
                                            onEdit={() => setEditing("orgPage")}
                                            rows={[
                                                {
                                                    label: t("brandingTitle"),
                                                    value: notSet(
                                                        values.orgTitle
                                                    )
                                                },
                                                {
                                                    label: t(
                                                        "brandingSubtitle"
                                                    ),
                                                    value: notSet(
                                                        values.orgSubtitle
                                                    )
                                                }
                                            ]}
                                        />
                                    )}

                                    <SettingsSummaryGroup
                                        title={t("resourceLoginPageTitle")}
                                        description={t(
                                            "resourceLoginPageDescription"
                                        )}
                                        disabled={groupsDisabled}
                                        onEdit={() =>
                                            setEditing("resourcePage")
                                        }
                                        rows={[
                                            {
                                                label: t("brandingTitle"),
                                                value: notSet(
                                                    values.resourceTitle
                                                )
                                            },
                                            {
                                                label: t("brandingSubtitle"),
                                                value: notSet(
                                                    values.resourceSubtitle
                                                )
                                            }
                                        ]}
                                    />

                                    {showCustomCss && (
                                        <SettingsSummaryGroup
                                            title={t("brandingCustomCssTitle")}
                                            description={t(
                                                "brandingCustomCssDescription"
                                            )}
                                            disabled={groupsDisabled}
                                            onEdit={() =>
                                                setEditing("customCss")
                                            }
                                            rows={[
                                                {
                                                    label: t(
                                                        "brandingCustomCss"
                                                    ),
                                                    value: values.customCss.trim()
                                                        ? t(
                                                              "brandingCustomCssLength",
                                                              {
                                                                  count: values
                                                                      .customCss
                                                                      .length
                                                              }
                                                          )
                                                        : t("brandingNotSet")
                                                }
                                            ]}
                                        />
                                    )}
                                </div>
                            </div>
                        </SettingsFormCell>
                    </SettingsFormGrid>
                </SettingsSectionForm>
            </SettingsSectionBody>

            <SettingsSectionFooter>
                <Button
                    type="button"
                    variant="outline"
                    onClick={() => setConfirmReset(true)}
                    disabled={saving || groupsDisabled}
                >
                    {t("authPageBrandingResetDefaults")}
                </Button>
                <Button
                    type="button"
                    onClick={onSave}
                    loading={saving}
                    disabled={
                        saving || !canEdit || (!branding && !values.enabled)
                    }
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>

            <ConfirmDeleteDialog
                open={confirmReset}
                setOpen={setConfirmReset}
                title={t("authPageBrandingResetDefaultsTitle")}
                dialog={<p>{t("authPageBrandingResetDefaultsDescription")}</p>}
                buttonText={t("authPageBrandingResetDefaults")}
                string={t("authPageBrandingResetConfirmPhrase")}
                warningText={t("authPageBrandingResetWarningText")}
                onConfirm={onResetToDefaults}
            />
            {editing === "appearance" && (
                <AppearanceCredenza
                    values={values}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "orgPage" && (
                <PageTextCredenza
                    formId="branding-org-page-form"
                    title={t("organizationLoginPageTitle")}
                    description={t("organizationLoginPageDescription")}
                    titleValue={values.orgTitle}
                    subtitleValue={values.orgSubtitle}
                    titleRequired={false}
                    placeholderHint={t("brandingOrgPlaceholderHint")}
                    onApply={(title, subtitle) =>
                        apply({ orgTitle: title, orgSubtitle: subtitle })
                    }
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "resourcePage" && (
                <PageTextCredenza
                    formId="branding-resource-page-form"
                    title={t("resourceLoginPageTitle")}
                    description={t("resourceLoginPageDescription")}
                    titleValue={values.resourceTitle}
                    subtitleValue={values.resourceSubtitle}
                    titleRequired={true}
                    placeholderHint={t("brandingResourcePlaceholderHint")}
                    onApply={(title, subtitle) =>
                        apply({
                            resourceTitle: title,
                            resourceSubtitle: subtitle
                        })
                    }
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "customCss" && (
                <CustomCssCredenza
                    values={values}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
        </SettingsSection>
    );
}

function DocsLink() {
    const t = useTranslations();
    return (
        <a
            href={BRANDING_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline inline-flex items-center gap-1"
        >
            {t("learnMore")}
            <ExternalLink className="size-3.5 shrink-0" />
        </a>
    );
}

function SectionCredenza(
    props: Omit<Parameters<typeof SettingsGroupCredenza>[0], "docsUrl">
) {
    return <SettingsGroupCredenza {...props} docsUrl={BRANDING_DOCS_URL} />;
}

type SectionCredenzaProps = {
    values: BrandingValues;
    onApply: (changes: Partial<BrandingValues>) => void;
    onClose: () => void;
};

function AppearanceCredenza({
    values,
    onApply,
    onClose
}: SectionCredenzaProps) {
    const t = useTranslations();

    const schema = z.object({
        primaryColor: z.string().regex(/^#([0-9a-f]{6}|[0-9a-f]{3})$/i, {
            message: t("brandingPrimaryColorInvalid")
        }),
        logoUrl: z.string().trim(),
        logoWidth: z.coerce.number<number>().int().min(1),
        logoHeight: z.coerce.number<number>().int().min(1)
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            primaryColor: values.primaryColor,
            logoUrl: values.logoUrl,
            logoWidth: values.logoWidth,
            logoHeight: values.logoHeight
        }
    });

    const formId = "branding-appearance-form";

    return (
        <SectionCredenza
            formId={formId}
            title={t("brandingSectionAppearance")}
            description={t("brandingSectionAppearanceDescription")}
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
                        name="primaryColor"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {t("brandingPrimaryColor")}
                                </FormLabel>
                                <div className="flex items-center gap-2">
                                    <label
                                        className="size-8 shrink-0 rounded-sm border cursor-pointer"
                                        aria-hidden="true"
                                        style={{
                                            backgroundColor: field.value
                                        }}
                                    >
                                        <input
                                            type="color"
                                            {...field}
                                            className="sr-only"
                                        />
                                    </label>
                                    <FormControl>
                                        <Input {...field} />
                                    </FormControl>
                                </div>
                                <FormMessage />
                            </FormItem>
                        )}
                    />

                    <FormField
                        control={form.control}
                        name="logoUrl"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {build === "enterprise"
                                        ? t("brandingLogoURLOrPath")
                                        : t("brandingLogoURL")}
                                </FormLabel>
                                <FormControl>
                                    <Input {...field} />
                                </FormControl>
                                <FormDescription>
                                    {build === "enterprise"
                                        ? t("brandingLogoPathDescription")
                                        : t("brandingLogoURLDescription")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />

                    <div className="flex gap-3 items-start">
                        <FormField
                            control={form.control}
                            name="logoWidth"
                            render={({ field }) => (
                                <FormItem className="grow">
                                    <FormLabel>
                                        {t("brandingLogoWidth")}
                                    </FormLabel>
                                    <FormControl>
                                        <Input
                                            type="number"
                                            min={1}
                                            {...field}
                                        />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                        <span className="relative top-8">
                            <XIcon className="text-muted-foreground size-4" />
                        </span>
                        <FormField
                            control={form.control}
                            name="logoHeight"
                            render={({ field }) => (
                                <FormItem className="grow">
                                    <FormLabel>
                                        {t("brandingLogoHeight")}
                                    </FormLabel>
                                    <FormControl>
                                        <Input
                                            type="number"
                                            min={1}
                                            {...field}
                                        />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    </div>
                </form>
            </Form>
        </SectionCredenza>
    );
}

function PageTextCredenza({
    formId,
    title,
    description,
    titleValue,
    subtitleValue,
    titleRequired,
    placeholderHint,
    onApply,
    onClose
}: {
    formId: string;
    title: string;
    description: string;
    titleValue: string;
    subtitleValue: string;
    titleRequired: boolean;
    placeholderHint: string;
    onApply: (title: string, subtitle: string) => void;
    onClose: () => void;
}) {
    const t = useTranslations();

    const schema = z.object({
        title: titleRequired
            ? z
                  .string()
                  .trim()
                  .min(1, { message: t("brandingTitleRequired") })
            : z.string().trim(),
        subtitle: z.string().trim()
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: { title: titleValue, subtitle: subtitleValue }
    });

    return (
        <SectionCredenza
            formId={formId}
            title={title}
            description={description}
            onClose={onClose}
        >
            <Form {...form}>
                <form
                    id={formId}
                    className="space-y-6"
                    onSubmit={form.handleSubmit((v) =>
                        onApply(v.title, v.subtitle)
                    )}
                >
                    <FormField
                        control={form.control}
                        name="title"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("brandingTitle")}</FormLabel>
                                <FormControl>
                                    <Input {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="subtitle"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("brandingSubtitle")}</FormLabel>
                                <FormControl>
                                    <Input {...field} />
                                </FormControl>
                                <FormDescription>
                                    {placeholderHint}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </form>
            </Form>
        </SectionCredenza>
    );
}

function CustomCssCredenza({ values, onApply, onClose }: SectionCredenzaProps) {
    const t = useTranslations();

    const schema = z.object({
        customCss: z.string().max(100_000)
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: { customCss: values.customCss }
    });

    const formId = "branding-custom-css-form";

    return (
        <SectionCredenza
            formId={formId}
            title={t("brandingCustomCssTitle")}
            description={t("brandingCustomCssDescription")}
            onClose={onClose}
        >
            <Form {...form}>
                <form id={formId} onSubmit={form.handleSubmit(onApply)}>
                    <FormField
                        control={form.control}
                        name="customCss"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("brandingCustomCss")}</FormLabel>
                                <FormControl>
                                    <Textarea
                                        {...field}
                                        rows={14}
                                        spellCheck={false}
                                        className="font-mono text-xs"
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t("brandingCustomCssHelp")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </form>
            </Form>
        </SectionCredenza>
    );
}

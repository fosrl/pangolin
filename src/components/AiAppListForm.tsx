"use client";

import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { StrategySelect } from "@app/components/StrategySelect";
import { SwitchInput } from "@app/components/SwitchInput";
import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import { CheckboxWithLabel } from "@app/components/ui/checkbox";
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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { Textarea } from "@app/components/ui/textarea";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import {
    AI_APP_CATALOG,
    AI_APP_CATEGORIES,
    AI_GUARDRAIL_ACTIONS,
    AI_PII_TEMPLATE,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiAppSupportsRegulation,
    aiAppSupportsUpstream,
    aiRegexPatternError,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    AiAppListDetail,
    AiAppListMode,
    AiAppListRouting,
    CreateAiAppListResponse
} from "@server/routers/aiGovernance/types";
import type { ListAllSiteResourcesByOrgResponse } from "@server/routers/siteResource/listAllSiteResourcesByOrg";
import { useQuery } from "@tanstack/react-query";
import type { AxiosResponse } from "axios";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { z } from "zod";

type AiAppListFormProps = {
    orgId: string;
    // Present when editing an existing list.
    list?: AiAppListDetail;
};

const FORM_ID = "ai-app-list-form";

// "none" stands in for the empty flags value, which a Select can't hold.
const NO_FLAGS = "none";

type RuleValues = {
    name: string;
    pattern: string;
    flags: string;
    action: (typeof AI_GUARDRAIL_ACTIONS)[number];
    redactionStrategy: (typeof AI_REDACTION_STRATEGIES)[number];
    entityType: string;
    allowedValues: string; // one per line
    template?: "pii";
};

function toRuleValues(rule: AiRegexRule): RuleValues {
    return {
        name: rule.name,
        pattern: rule.pattern,
        flags: rule.flags || NO_FLAGS,
        action: rule.action,
        redactionStrategy: rule.redactionStrategy,
        entityType: rule.entityType,
        allowedValues: rule.allowedValues.join("\n"),
        ...(rule.template ? { template: rule.template } : {})
    };
}

function fromRuleValues(rule: RuleValues): AiRegexRule {
    return {
        name: rule.name,
        pattern: rule.pattern,
        flags: (rule.flags === NO_FLAGS
            ? ""
            : rule.flags) as AiRegexRule["flags"],
        action: rule.action,
        redactionStrategy: rule.redactionStrategy,
        entityType: rule.entityType,
        allowedValues: rule.allowedValues
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean),
        ...(rule.template ? { template: rule.template } : {})
    };
}

export default function AiAppListForm({ orgId, list }: AiAppListFormProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { isPaidUser } = usePaidStatus();
    const [loading, setLoading] = useState(false);
    // Block lists are free. Regulating apps, and secrets detection within
    // that, need a paid plan.
    const regulateAllowed = isPaidUser(tierMatrix.aiGovernance);
    const secretsAllowed = isPaidUser(tierMatrix.aiSecretsDetection);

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
                    name: z
                        .string()
                        .trim()
                        .min(1, { message: t("nameRequired") })
                        .max(255),
                    description: z.string().trim().max(1000),
                    mode: z.enum(["block", "regulate"]),
                    apps: z.array(z.string()),
                    secretsEnabled: z.boolean(),
                    secretsAction: z.enum(AI_GUARDRAIL_ACTIONS),
                    regexRules: z.array(
                        z.object({
                            name: z
                                .string()
                                .trim()
                                .min(1, { message: t("nameRequired") })
                                .max(255),
                            pattern: z.string(),
                            flags: z.string(),
                            action: z.enum(AI_GUARDRAIL_ACTIONS),
                            redactionStrategy: z.enum(AI_REDACTION_STRATEGIES),
                            entityType: z
                                .string()
                                .trim()
                                .max(64)
                                .regex(/^[A-Za-z0-9_]*$/, {
                                    message: t("aiRegexEntityTypeInvalid")
                                }),
                            allowedValues: z.string(),
                            template: z.literal("pii").optional()
                        })
                    ),
                    routing: z.enum(["device", "gateway"]),
                    gatewaySiteResourceId: z.number().nullable()
                })
                .superRefine((values, ctx) => {
                    if (values.apps.length === 0) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["apps"],
                            message: t("aiAppListAppsRequired")
                        });
                    }
                    if (
                        values.mode === "regulate" &&
                        values.apps.some((id) => !aiAppSupportsRegulation(id))
                    ) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["apps"],
                            message: t("aiAppListBlockOnlyAppsSelected")
                        });
                    }
                    values.regexRules.forEach((rule, index) => {
                        if (aiRegexPatternError(rule.pattern)) {
                            ctx.addIssue({
                                code: "custom",
                                path: ["regexRules", index, "pattern"],
                                message: t("aiRegexPatternInvalid")
                            });
                        }
                    });
                    if (
                        values.mode === "regulate" &&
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

    type FormValues = z.infer<typeof schema>;

    const form = useForm<FormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: list?.name ?? "",
            description: list?.description ?? "",
            mode:
                list?.mode ??
                (regulateAllowed && !env.flags.disableEnterpriseFeatures
                    ? "regulate"
                    : "block"),
            apps: list?.apps ?? [],
            secretsEnabled: list?.secretsEnabled ?? secretsAllowed,
            secretsAction: list?.secretsAction ?? "block",
            regexRules: (list?.regexRules ?? []).map(toRuleValues),
            routing: list?.routing ?? "device",
            gatewaySiteResourceId: list?.gatewaySiteResourceId ?? null
        }
    });

    const rules = useFieldArray({ control: form.control, name: "regexRules" });

    const mode = form.watch("mode");
    const routing = form.watch("routing");
    const selectedApps = form.watch("apps");
    const regulate = mode === "regulate";
    // An unpaid org can still open a regulate list, read only.
    const disabled = regulate && !regulateAllowed;

    async function onSubmit(values: FormValues) {
        setLoading(true);
        try {
            const body = {
                name: values.name,
                description: values.description || null,
                apps: values.apps,
                secretsEnabled: values.secretsEnabled && secretsAllowed,
                secretsAction: values.secretsAction,
                regexRules: values.regexRules.map(fromRuleValues),
                routing: values.routing,
                gatewaySiteResourceId:
                    values.routing === "gateway"
                        ? values.gatewaySiteResourceId
                        : null
            };
            if (list) {
                await api.post(
                    `/org/${orgId}/ai-app-list/${list.aiAppListId}`,
                    body
                );
                toast({
                    title: t("success"),
                    description: t("aiAppListSaved")
                });
                router.refresh();
            } else {
                const res = await api.put<
                    AxiosResponse<CreateAiAppListResponse>
                >(`/org/${orgId}/ai-app-list`, { ...body, mode: values.mode });
                toast({
                    title: t("success"),
                    description: t("aiAppListCreated")
                });
                router.push(
                    `/${orgId}/settings/ai-app-lists/${res.data.data.aiAppListId}`
                );
            }
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("aiAppListErrorSave"),
                description: formatAxiosError(e)
            });
        } finally {
            setLoading(false);
        }
    }

    const modeOptions = [
        ...(env.flags.disableEnterpriseFeatures && !list
            ? []
            : [
                  {
                      id: "regulate" as const,
                      title: t("aiAppListModeRegulate"),
                      description: t("aiAppListModeRegulateDescription"),
                      disabled: !!list && list.mode !== "regulate"
                  }
              ]),
        {
            id: "block" as const,
            title: t("aiAppListModeBlock"),
            description: t("aiAppListModeBlockDescription"),
            disabled: !!list && list.mode !== "block"
        }
    ];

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

    const actionLabel = (action: string) =>
        action === "block"
            ? t("aiGuardrailActionBlock")
            : action === "redact"
              ? t("aiGuardrailActionRedact")
              : t("aiGuardrailActionDetect");

    const strategyLabel = (strategy: string) =>
        strategy === "mask"
            ? t("aiRedactionStrategyMask")
            : strategy === "hash"
              ? t("aiRedactionStrategyHash")
              : t("aiRedactionStrategyReplace");

    const categoryLabel = (category: string) =>
        category === "desktop"
            ? t("aiAppCategoryDesktop")
            : category === "agent"
              ? t("aiAppCategoryAgent")
              : t("aiAppCategoryBrowser");

    function addPiiTemplate() {
        const existing = new Set(
            form.getValues("regexRules").map((r) => `${r.flags}/${r.pattern}`)
        );
        for (const rule of AI_PII_TEMPLATE) {
            const values = toRuleValues(rule);
            if (!existing.has(`${values.flags}/${values.pattern}`)) {
                rules.append(values);
            }
        }
    }

    function addCustomRule() {
        rules.append({
            name: "",
            pattern: "",
            flags: NO_FLAGS,
            action: "block",
            redactionStrategy: "replace",
            entityType: "",
            allowedValues: ""
        });
    }

    const actionSelect = (value: string, onChange: (value: string) => void) => (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
            <SelectTrigger className="w-full">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {AI_GUARDRAIL_ACTIONS.map((action) => (
                    <SelectItem key={action} value={action}>
                        {actionLabel(action)}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );

    return (
        <Form {...form}>
            <form id={FORM_ID} onSubmit={form.handleSubmit(onSubmit)}>
                <SettingsContainer>
                    {regulate && (
                        <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />
                    )}

                    <SettingsSection>
                        <SettingsSectionHeader>
                            <SettingsSectionTitle>
                                {t("general")}
                            </SettingsSectionTitle>
                            <SettingsSectionDescription>
                                {t("aiAppListGeneralDescription")}
                            </SettingsSectionDescription>
                        </SettingsSectionHeader>
                        <SettingsSectionBody>
                            <SettingsSectionForm variant="half">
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
                                            name="mode"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t("aiAppListMode")}
                                                    </FormLabel>
                                                    <StrategySelect<AiAppListMode>
                                                        idPrefix="ai-app-list-mode"
                                                        value={field.value}
                                                        options={modeOptions}
                                                        onChange={(
                                                            value: AiAppListMode
                                                        ) => {
                                                            field.onChange(
                                                                value
                                                            );
                                                            // Block-only apps
                                                            // can't be
                                                            // regulated.
                                                            if (
                                                                value ===
                                                                "regulate"
                                                            ) {
                                                                form.setValue(
                                                                    "apps",
                                                                    form
                                                                        .getValues(
                                                                            "apps"
                                                                        )
                                                                        .filter(
                                                                            aiAppSupportsRegulation
                                                                        )
                                                                );
                                                            }
                                                        }}
                                                        cols={2}
                                                    />
                                                    <FormDescription>
                                                        {t(
                                                            "aiAppListModeFixed"
                                                        )}
                                                    </FormDescription>
                                                </FormItem>
                                            )}
                                        />
                                    </SettingsFormCell>
                                </SettingsFormGrid>
                            </SettingsSectionForm>
                        </SettingsSectionBody>
                    </SettingsSection>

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
                        </SettingsSectionBody>
                    </SettingsSection>

                    {regulate && (
                        <SettingsSection>
                            <SettingsSectionHeader>
                                <SettingsSectionTitle>
                                    {t("aiAppListGuardrails")}
                                </SettingsSectionTitle>
                                <SettingsSectionDescription>
                                    {t("aiAppListGuardrailsDescription")}
                                </SettingsSectionDescription>
                            </SettingsSectionHeader>
                            <SettingsSectionBody>
                                <SettingsSectionForm variant="half">
                                    <SettingsFormGrid>
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="secretsEnabled"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormControl>
                                                            <SwitchInput
                                                                id="secretsEnabled"
                                                                label={t(
                                                                    "aiSecretsDetection"
                                                                )}
                                                                description={t(
                                                                    "aiSecretsDetectionDescription"
                                                                )}
                                                                checked={
                                                                    field.value &&
                                                                    secretsAllowed
                                                                }
                                                                onCheckedChange={
                                                                    field.onChange
                                                                }
                                                                disabled={
                                                                    disabled ||
                                                                    !secretsAllowed
                                                                }
                                                            />
                                                        </FormControl>
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>
                                        {regulateAllowed && !secretsAllowed && (
                                            <SettingsFormCell span="full">
                                                <PaidFeaturesAlert
                                                    tiers={
                                                        tierMatrix.aiSecretsDetection
                                                    }
                                                />
                                            </SettingsFormCell>
                                        )}
                                        {form.watch("secretsEnabled") &&
                                            secretsAllowed && (
                                                <SettingsFormCell span="half">
                                                    <FormField
                                                        control={form.control}
                                                        name="secretsAction"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "aiGuardrailAction"
                                                                    )}
                                                                </FormLabel>
                                                                {actionSelect(
                                                                    field.value,
                                                                    field.onChange
                                                                )}
                                                            </FormItem>
                                                        )}
                                                    />
                                                </SettingsFormCell>
                                            )}
                                    </SettingsFormGrid>
                                </SettingsSectionForm>

                                <div className="mt-8 space-y-4">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <p className="text-sm font-semibold">
                                                {t("aiRegexRules")}
                                            </p>
                                            <p className="text-sm text-muted-foreground">
                                                {t("aiRegexRulesDescription")}
                                            </p>
                                        </div>
                                        <div className="flex gap-2">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={addPiiTemplate}
                                                disabled={disabled}
                                            >
                                                <Plus className="mr-2 h-4 w-4" />
                                                {t("aiRegexAddPii")}
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={addCustomRule}
                                                disabled={disabled}
                                            >
                                                <Plus className="mr-2 h-4 w-4" />
                                                {t("aiRegexAddCustom")}
                                            </Button>
                                        </div>
                                    </div>

                                    {rules.fields.length === 0 && (
                                        <p className="text-sm text-muted-foreground">
                                            {t("aiRegexRulesEmpty")}
                                        </p>
                                    )}

                                    {rules.fields.map((rule, index) => {
                                        const action = form.watch(
                                            `regexRules.${index}.action`
                                        );
                                        return (
                                            <div
                                                key={rule.id}
                                                className="rounded-lg border p-4 space-y-4"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex items-center gap-2">
                                                        {rule.template ===
                                                            "pii" && (
                                                            <Badge variant="secondary">
                                                                {t(
                                                                    "aiRegexPiiBadge"
                                                                )}
                                                            </Badge>
                                                        )}
                                                    </div>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() =>
                                                            rules.remove(index)
                                                        }
                                                        disabled={disabled}
                                                    >
                                                        <Trash2 className="h-4 w-4" />
                                                        <span className="sr-only">
                                                            {t("delete")}
                                                        </span>
                                                    </Button>
                                                </div>
                                                <div className="grid gap-4 md:grid-cols-2">
                                                    <FormField
                                                        control={form.control}
                                                        name={`regexRules.${index}.name`}
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t("name")}
                                                                </FormLabel>
                                                                <FormControl>
                                                                    <Input
                                                                        autoComplete="off"
                                                                        disabled={
                                                                            disabled
                                                                        }
                                                                        {...field}
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name={`regexRules.${index}.entityType`}
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "aiRegexEntityType"
                                                                    )}
                                                                </FormLabel>
                                                                <FormControl>
                                                                    <Input
                                                                        autoComplete="off"
                                                                        placeholder="REGEX_MATCH"
                                                                        disabled={
                                                                            disabled
                                                                        }
                                                                        {...field}
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <div className="md:col-span-2 grid gap-4 md:grid-cols-[1fr_8rem]">
                                                        <FormField
                                                            control={
                                                                form.control
                                                            }
                                                            name={`regexRules.${index}.pattern`}
                                                            render={({
                                                                field
                                                            }) => (
                                                                <FormItem>
                                                                    <FormLabel>
                                                                        {t(
                                                                            "aiRegexPattern"
                                                                        )}
                                                                    </FormLabel>
                                                                    <FormControl>
                                                                        <Input
                                                                            autoComplete="off"
                                                                            spellCheck={
                                                                                false
                                                                            }
                                                                            className="font-mono"
                                                                            disabled={
                                                                                disabled
                                                                            }
                                                                            {...field}
                                                                        />
                                                                    </FormControl>
                                                                    <FormMessage />
                                                                </FormItem>
                                                            )}
                                                        />
                                                        <FormField
                                                            control={
                                                                form.control
                                                            }
                                                            name={`regexRules.${index}.flags`}
                                                            render={({
                                                                field
                                                            }) => (
                                                                <FormItem>
                                                                    <FormLabel>
                                                                        {t(
                                                                            "aiRegexFlags"
                                                                        )}
                                                                    </FormLabel>
                                                                    <Select
                                                                        value={
                                                                            field.value
                                                                        }
                                                                        onValueChange={
                                                                            field.onChange
                                                                        }
                                                                        disabled={
                                                                            disabled
                                                                        }
                                                                    >
                                                                        <SelectTrigger className="w-full">
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent>
                                                                            {AI_REGEX_FLAGS.map(
                                                                                (
                                                                                    flags
                                                                                ) => (
                                                                                    <SelectItem
                                                                                        key={
                                                                                            flags ||
                                                                                            NO_FLAGS
                                                                                        }
                                                                                        value={
                                                                                            flags ||
                                                                                            NO_FLAGS
                                                                                        }
                                                                                    >
                                                                                        {flags ||
                                                                                            t(
                                                                                                "none"
                                                                                            )}
                                                                                    </SelectItem>
                                                                                )
                                                                            )}
                                                                        </SelectContent>
                                                                    </Select>
                                                                </FormItem>
                                                            )}
                                                        />
                                                    </div>
                                                    <FormField
                                                        control={form.control}
                                                        name={`regexRules.${index}.action`}
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "aiGuardrailAction"
                                                                    )}
                                                                </FormLabel>
                                                                {actionSelect(
                                                                    field.value,
                                                                    field.onChange
                                                                )}
                                                            </FormItem>
                                                        )}
                                                    />
                                                    {action === "redact" && (
                                                        <FormField
                                                            control={
                                                                form.control
                                                            }
                                                            name={`regexRules.${index}.redactionStrategy`}
                                                            render={({
                                                                field
                                                            }) => (
                                                                <FormItem>
                                                                    <FormLabel>
                                                                        {t(
                                                                            "aiRedactionStrategy"
                                                                        )}
                                                                    </FormLabel>
                                                                    <Select
                                                                        value={
                                                                            field.value
                                                                        }
                                                                        onValueChange={
                                                                            field.onChange
                                                                        }
                                                                        disabled={
                                                                            disabled
                                                                        }
                                                                    >
                                                                        <SelectTrigger className="w-full">
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent>
                                                                            {AI_REDACTION_STRATEGIES.map(
                                                                                (
                                                                                    s
                                                                                ) => (
                                                                                    <SelectItem
                                                                                        key={
                                                                                            s
                                                                                        }
                                                                                        value={
                                                                                            s
                                                                                        }
                                                                                    >
                                                                                        {strategyLabel(
                                                                                            s
                                                                                        )}
                                                                                    </SelectItem>
                                                                                )
                                                                            )}
                                                                        </SelectContent>
                                                                    </Select>
                                                                </FormItem>
                                                            )}
                                                        />
                                                    )}
                                                    <div className="md:col-span-2">
                                                        <FormField
                                                            control={
                                                                form.control
                                                            }
                                                            name={`regexRules.${index}.allowedValues`}
                                                            render={({
                                                                field
                                                            }) => (
                                                                <FormItem>
                                                                    <FormLabel>
                                                                        {t(
                                                                            "aiRegexAllowedValues"
                                                                        )}
                                                                    </FormLabel>
                                                                    <FormControl>
                                                                        <Textarea
                                                                            rows={
                                                                                2
                                                                            }
                                                                            className="font-mono text-sm"
                                                                            spellCheck={
                                                                                false
                                                                            }
                                                                            disabled={
                                                                                disabled
                                                                            }
                                                                            {...field}
                                                                        />
                                                                    </FormControl>
                                                                    <FormDescription>
                                                                        {t(
                                                                            "aiRegexAllowedValuesDescription"
                                                                        )}
                                                                    </FormDescription>
                                                                </FormItem>
                                                            )}
                                                        />
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </SettingsSectionBody>
                        </SettingsSection>
                    )}

                    {regulate && (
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
                                                            options={
                                                                routingOptions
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
                                                                    <SelectTrigger className="w-full">
                                                                        <SelectValue
                                                                            placeholder={t(
                                                                                "aiAppListGatewayPlaceholder"
                                                                            )}
                                                                        />
                                                                    </SelectTrigger>
                                                                    <SelectContent>
                                                                        {gateways.map(
                                                                            (
                                                                                g
                                                                            ) => (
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
                                                            {selectedApps.map(
                                                                (id) => {
                                                                    const app =
                                                                        AI_APP_CATALOG.find(
                                                                            (
                                                                                a
                                                                            ) =>
                                                                                a.id ===
                                                                                id
                                                                        );
                                                                    if (!app)
                                                                        return null;
                                                                    return (
                                                                        <li
                                                                            key={
                                                                                id
                                                                            }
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
                                                                }
                                                            )}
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
                                </SettingsSectionForm>
                            </SettingsSectionBody>
                        </SettingsSection>
                    )}
                </SettingsContainer>

                <div className="flex justify-end space-x-2 mt-8">
                    {!list && (
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() =>
                                router.push(`/${orgId}/settings/ai-app-lists`)
                            }
                        >
                            {t("cancel")}
                        </Button>
                    )}
                    <Button
                        type="submit"
                        loading={loading}
                        disabled={loading || disabled}
                    >
                        {list ? t("saveSettings") : t("aiAppListCreate")}
                    </Button>
                </div>
            </form>
        </Form>
    );
}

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
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import {
    AiGuardrailCredenza,
    type AiGuardrailValues
} from "@app/components/AiGuardrailCredenza";
import { ToggleCardRow } from "@app/components/ToggleCardRow";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { StrategySelect } from "@app/components/StrategySelect";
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
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import {
    AI_APP_CATALOG,
    AI_APP_CATEGORIES,
    AI_GUARDRAIL_ACTIONS,
    AI_PII_DEFINITIONS,
    AI_PII_TYPES,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiAppSupportsRegulation,
    aiAppSupportsUpstream,
    type AiGuardrailAction,
    type AiPiiType,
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
import { useForm } from "react-hook-form";
import { z } from "zod";

type AiAppListFormProps = {
    orgId: string;
    // Present when editing an existing list.
    list?: AiAppListDetail;
};

const FORM_ID = "ai-app-list-form";

type PiiValues = {
    enabled: boolean;
    action: AiGuardrailAction;
    pattern: string;
    allowedValues: string[];
};

/** What the guardrail modal is editing. */
type Editing =
    | { kind: "secrets" }
    | { kind: "pii"; type: AiPiiType }
    // index is unset when adding a rule
    | { kind: "custom"; index?: number };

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
                    pii: z.record(
                        z.enum(AI_PII_TYPES),
                        z.object({
                            enabled: z.boolean(),
                            action: z.enum(AI_GUARDRAIL_ACTIONS),
                            pattern: z.string(),
                            allowedValues: z.array(z.string())
                        })
                    ),
                    regexRules: z.array(
                        z.object({
                            name: z.string(),
                            pattern: z.string(),
                            flags: z.enum(AI_REGEX_FLAGS),
                            action: z.enum(AI_GUARDRAIL_ACTIONS),
                            redactionStrategy: z.enum(AI_REDACTION_STRATEGIES),
                            entityType: z.string(),
                            allowedValues: z.array(z.string())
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
            pii: Object.fromEntries(
                AI_PII_TYPES.map((type) => {
                    const detector = list?.piiDetectors.find(
                        (d) => d.type === type
                    );
                    return [
                        type,
                        {
                            enabled: !!detector,
                            action: detector?.action ?? "redact",
                            pattern:
                                detector?.pattern ??
                                AI_PII_DEFINITIONS[type].pattern,
                            allowedValues: detector?.allowedValues ?? []
                        }
                    ];
                })
            ) as Record<AiPiiType, PiiValues>,
            regexRules: list?.regexRules ?? [],
            routing: list?.routing ?? "device",
            gatewaySiteResourceId: list?.gatewaySiteResourceId ?? null
        }
    });

    const [editing, setEditing] = useState<Editing | null>(null);
    const secretsEnabled = form.watch("secretsEnabled");
    const secretsAction = form.watch("secretsAction");
    const pii = form.watch("pii");
    const regexRules = form.watch("regexRules");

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
                piiDetectors: AI_PII_TYPES.filter(
                    (type) => values.pii[type].enabled
                ).map((type) => {
                    const { action, pattern, allowedValues } = values.pii[type];
                    return {
                        type,
                        action,
                        // Only what differs from the built-in detector.
                        ...(pattern !== AI_PII_DEFINITIONS[type].pattern
                            ? { pattern }
                            : {}),
                        ...(allowedValues.length > 0 ? { allowedValues } : {})
                    };
                }),
                regexRules: values.regexRules,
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

    const categoryLabel = (category: string) =>
        category === "desktop"
            ? t("aiAppCategoryDesktop")
            : category === "agent"
              ? t("aiAppCategoryAgent")
              : t("aiAppCategoryBrowser");

    const piiLabels: Record<AiPiiType, { label: string; description: string }> =
        {
            EMAIL: {
                label: t("aiPiiEmail"),
                description: t("aiPiiEmailDescription")
            },
            PHONE_NUMBER: {
                label: t("aiPiiPhone"),
                description: t("aiPiiPhoneDescription")
            },
            US_SSN: {
                label: t("aiPiiSsn"),
                description: t("aiPiiSsnDescription")
            },
            CREDIT_CARD: {
                label: t("aiPiiCard"),
                description: t("aiPiiCardDescription")
            },
            IP_ADDRESS: {
                label: t("aiPiiIp"),
                description: t("aiPiiIpDescription")
            }
        };

    const actionSummary = (action: AiGuardrailAction) =>
        action === "block"
            ? t("aiGuardrailSummaryBlock")
            : action === "redact"
              ? t("aiGuardrailSummaryRedact")
              : t("aiGuardrailSummaryDetect");

    const piiSummary = (type: AiPiiType) => {
        const values = pii[type];
        const parts = [actionSummary(values.action)];
        if (values.pattern !== AI_PII_DEFINITIONS[type].pattern) {
            parts.push(t("aiPiiCustomPattern"));
        }
        if (values.allowedValues.length > 0) {
            parts.push(
                t("aiPiiAllowedCount", { count: values.allowedValues.length })
            );
        }
        return parts.join(" · ");
    };

    function credenzaProps(e: Editing) {
        const blank: AiGuardrailValues = {
            name: "",
            action: "block",
            pattern: "",
            flags: "",
            redactionStrategy: "replace",
            entityType: "",
            allowedValues: []
        };
        if (e.kind === "secrets") {
            return {
                kind: "secrets" as const,
                title: t("aiSecretsDetection"),
                description: t("aiSecretsDetectionDescription"),
                values: { ...blank, action: secretsAction },
                onSave: (v: AiGuardrailValues) =>
                    form.setValue("secretsAction", v.action, {
                        shouldDirty: true
                    })
            };
        }
        if (e.kind === "pii") {
            const current = pii[e.type];
            return {
                kind: "pii" as const,
                title: piiLabels[e.type].label,
                description: piiLabels[e.type].description,
                values: {
                    ...blank,
                    action: current.action,
                    pattern: current.pattern,
                    allowedValues: current.allowedValues
                },
                defaultPattern: AI_PII_DEFINITIONS[e.type].pattern,
                onSave: (v: AiGuardrailValues) =>
                    form.setValue(
                        `pii.${e.type}`,
                        {
                            enabled: true,
                            action: v.action,
                            pattern: v.pattern,
                            allowedValues: v.allowedValues
                        },
                        { shouldDirty: true }
                    )
            };
        }
        const existing =
            e.index !== undefined ? regexRules[e.index] : undefined;
        return {
            kind: "custom" as const,
            title: existing ? existing.name : t("aiRegexAddCustom"),
            description: t("aiRegexRulesCustomDescription"),
            values: existing ?? blank,
            onSave: (v: AiGuardrailValues) => {
                const rule: AiRegexRule = {
                    ...v,
                    flags: v.flags as AiRegexRule["flags"]
                };
                form.setValue(
                    "regexRules",
                    e.index !== undefined
                        ? regexRules.map((r, i) => (i === e.index ? rule : r))
                        : [...regexRules, rule],
                    { shouldDirty: true }
                );
            }
        };
    }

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
                                    {regulateAllowed && !secretsAllowed && (
                                        <PaidFeaturesAlert
                                            tiers={
                                                tierMatrix.aiSecretsDetection
                                            }
                                        />
                                    )}
                                    <ToggleCardRow
                                        id="secrets"
                                        title={t("aiSecretsDetection")}
                                        description={t(
                                            "aiSecretsDetectionDescription"
                                        )}
                                        summary={actionSummary(secretsAction)}
                                        active={
                                            secretsEnabled && secretsAllowed
                                        }
                                        onToggle={(on) =>
                                            form.setValue(
                                                "secretsEnabled",
                                                on,
                                                {
                                                    shouldDirty: true
                                                }
                                            )
                                        }
                                        onConfigure={() =>
                                            setEditing({ kind: "secrets" })
                                        }
                                        disabled={disabled || !secretsAllowed}
                                    />

                                    <SettingsSubsectionHeader className="pt-4">
                                        <SettingsSubsectionTitle>
                                            {t("aiPiiDetection")}
                                        </SettingsSubsectionTitle>
                                        <SettingsSubsectionDescription>
                                            {t("aiPiiDetectionDescription")}
                                        </SettingsSubsectionDescription>
                                    </SettingsSubsectionHeader>
                                    <div className="flex flex-col gap-3">
                                        {AI_PII_TYPES.map((type) => (
                                            <ToggleCardRow
                                                key={type}
                                                id={`pii-${type}`}
                                                title={piiLabels[type].label}
                                                description={
                                                    piiLabels[type].description
                                                }
                                                summary={piiSummary(type)}
                                                active={pii[type].enabled}
                                                onToggle={(on) =>
                                                    form.setValue(
                                                        `pii.${type}.enabled`,
                                                        on,
                                                        { shouldDirty: true }
                                                    )
                                                }
                                                onConfigure={() =>
                                                    setEditing({
                                                        kind: "pii",
                                                        type
                                                    })
                                                }
                                                disabled={disabled}
                                            />
                                        ))}
                                    </div>

                                    <SettingsSubsectionHeader>
                                        <SettingsSubsectionTitle>
                                            {t("aiRegexRules")}
                                        </SettingsSubsectionTitle>
                                        <SettingsSubsectionDescription>
                                            {t("aiRegexRulesCustomDescription")}
                                        </SettingsSubsectionDescription>
                                    </SettingsSubsectionHeader>
                                    {regexRules.length === 0 ? (
                                        <p className="text-sm text-muted-foreground">
                                            {t("aiRegexRulesEmpty")}
                                        </p>
                                    ) : (
                                        <div className="flex flex-col gap-3">
                                            {regexRules.map((rule, index) => (
                                                <ToggleCardRow
                                                    key={`${index}-${rule.pattern}`}
                                                    id={`regex-${index}`}
                                                    title={rule.name}
                                                    description=""
                                                    summary={`${actionSummary(rule.action)} · ${rule.pattern}`}
                                                    active
                                                    onConfigure={() =>
                                                        setEditing({
                                                            kind: "custom",
                                                            index
                                                        })
                                                    }
                                                    disabled={disabled}
                                                    actions={
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-auto p-1"
                                                            disabled={disabled}
                                                            onClick={() =>
                                                                form.setValue(
                                                                    "regexRules",
                                                                    regexRules.filter(
                                                                        (
                                                                            _,
                                                                            i
                                                                        ) =>
                                                                            i !==
                                                                            index
                                                                    ),
                                                                    {
                                                                        shouldDirty: true
                                                                    }
                                                                )
                                                            }
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                            <span className="sr-only">
                                                                {t("delete")}
                                                            </span>
                                                        </Button>
                                                    }
                                                />
                                            ))}
                                        </div>
                                    )}
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            setEditing({ kind: "custom" })
                                        }
                                        disabled={disabled}
                                    >
                                        <Plus className="h-4 w-4" />
                                        {t("aiRegexAddCustom")}
                                    </Button>
                                </SettingsSectionForm>
                                {editing && (
                                    <AiGuardrailCredenza
                                        open
                                        onOpenChange={(open) => {
                                            if (!open) setEditing(null);
                                        }}
                                        {...credenzaProps(editing)}
                                    />
                                )}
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

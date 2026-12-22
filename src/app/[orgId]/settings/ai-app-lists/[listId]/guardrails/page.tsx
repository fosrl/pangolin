"use client";

import {
    AiGuardrailCredenza,
    type AiGuardrailValues
} from "@app/components/AiGuardrailCredenza";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { ToggleCardRow } from "@app/components/ToggleCardRow";
import { Button } from "@app/components/ui/button";
import { Form } from "@app/components/ui/form";
import { useAiAppListSettings } from "@app/hooks/useAiAppListSettings";
import {
    AI_GUARDRAIL_ACTIONS,
    AI_PII_DEFINITIONS,
    AI_PII_TYPES,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    type AiGuardrailAction,
    type AiPiiType,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

const FORM_ID = "ai-app-list-guardrails-form";

const schema = z.object({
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
    )
});

type FormValues = z.infer<typeof schema>;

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

export default function AiAppListGuardrailsPage() {
    const t = useTranslations();
    const { list, save, loading, regulateAllowed, secretsAllowed, disabled } =
        useAiAppListSettings();
    const [editing, setEditing] = useState<Editing | null>(null);

    const form = useForm<FormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            secretsEnabled: list.secretsEnabled && secretsAllowed,
            secretsAction: list.secretsAction,
            pii: Object.fromEntries(
                AI_PII_TYPES.map((type) => {
                    const detector = list.piiDetectors.find(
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
            regexRules: list.regexRules
        }
    });

    const secretsEnabled = form.watch("secretsEnabled");
    const secretsAction = form.watch("secretsAction");
    const pii = form.watch("pii");
    const regexRules = form.watch("regexRules");

    async function onSubmit(values: FormValues) {
        await save({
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
            regexRules: values.regexRules
        });
    }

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
        <SettingsContainer>
            <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />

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
                    <Form {...form}>
                        <form
                            id={FORM_ID}
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <SettingsSectionForm variant="half">
                                {regulateAllowed && !secretsAllowed && (
                                    <PaidFeaturesAlert
                                        tiers={tierMatrix.aiSecretsDetection}
                                    />
                                )}
                                <ToggleCardRow
                                    id="secrets"
                                    title={t("aiSecretsDetection")}
                                    description={t(
                                        "aiSecretsDetectionDescription"
                                    )}
                                    summary={actionSummary(secretsAction)}
                                    active={secretsEnabled && secretsAllowed}
                                    onToggle={(on) =>
                                        form.setValue("secretsEnabled", on, {
                                            shouldDirty: true
                                        })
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
                                                                    (_, i) =>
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
                        </form>
                    </Form>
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

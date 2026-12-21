"use client";

import {
    AiGuardrailCredenza,
    type AiGuardrailValues
} from "@app/components/AiGuardrailCredenza";
import LearnMoreLink from "@app/components/LearnMoreLink";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsFormCell,
    SettingsFormGrid,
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
import { ToggleCardRow } from "@app/components/ToggleCardRow";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import {
    AI_PII_DEFINITIONS,
    AI_PII_TYPES,
    type AiGuardrailAction,
    type AiPiiType,
    type AiRegexRule
} from "@app/lib/aiAppCatalog";
import {
    getAiBudgetScopeBodyField,
    type AiBudgetScope
} from "@app/lib/aiBudgetScope";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { AI_GOVERNANCE_DOCS } from "@app/lib/docsLinks";
import { aiGuardrailQueries } from "@app/lib/queries";
import type { AiGuardrailView } from "@server/lib/aiGovernance/guardrails";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";

// AI guardrails (secrets detection, PII detectors, custom regex) for one
// scope: a role, provider, model, public or private resource, or virtual API
// key. Pages use AiGuardrailsSection, which has its own save button. Modals
// stack AiGuardrailFields under their other fields and save it with
// saveAiGuardrail when they submit.

type PiiValues = {
    enabled: boolean;
    action: AiGuardrailAction;
    pattern: string;
    allowedValues: string[];
};

export type AiGuardrailFormValues = {
    secretsEnabled: boolean;
    secretsAction: AiGuardrailAction;
    pii: Record<AiPiiType, PiiValues>;
    regexRules: AiRegexRule[];
};

export function guardrailFormValues(
    guardrail: AiGuardrailView | null | undefined
): AiGuardrailFormValues {
    return {
        secretsEnabled: guardrail?.secretsEnabled ?? false,
        secretsAction: guardrail?.secretsAction ?? "block",
        pii: Object.fromEntries(
            AI_PII_TYPES.map((type) => {
                const detector = guardrail?.piiDetectors.find(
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
        regexRules: guardrail?.regexRules ?? []
    };
}

/** The request body for the form values. */
function guardrailBody(values: AiGuardrailFormValues, secretsAllowed: boolean) {
    return {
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
    };
}

/**
 * Creates, updates or deletes the scope's guardrail so it matches the form.
 * Nothing turned on means no guardrail.
 */
export async function saveAiGuardrail({
    api,
    orgId,
    scope,
    existing,
    values,
    secretsAllowed
}: {
    api: ReturnType<typeof createApiClient>;
    orgId: string;
    scope: AiBudgetScope;
    existing: AiGuardrailView | null | undefined;
    values: AiGuardrailFormValues;
    secretsAllowed: boolean;
}) {
    const body = guardrailBody(values, secretsAllowed);
    const empty =
        !body.secretsEnabled &&
        body.piiDetectors.length === 0 &&
        body.regexRules.length === 0;

    if (empty) {
        if (existing) await api.delete(`/ai-guardrail/${existing.guardrailId}`);
        return;
    }
    if (existing) {
        await api.post(`/ai-guardrail/${existing.guardrailId}`, body);
        return;
    }
    await api.put(`/org/${orgId}/ai-guardrail`, {
        [getAiBudgetScopeBodyField(scope)]: scope.id,
        ...body
    });
}

/** Whether guardrails show at all, and what the org's plan allows. */
export function useAiGuardrailAccess() {
    const { env } = useEnvContext();
    const { isPaidUser } = usePaidStatus();
    return {
        show: !env.flags.disableEnterpriseFeatures,
        allowed: isPaidUser(tierMatrix.aiGovernance),
        secretsAllowed: isPaidUser(tierMatrix.aiSecretsDetection)
    };
}

/** What the guardrail modal is editing. */
type Editing =
    | { kind: "secrets" }
    | { kind: "pii"; type: AiPiiType }
    // index is unset when adding a rule
    | { kind: "custom"; index?: number };

type AiGuardrailFieldsProps = {
    value: AiGuardrailFormValues;
    onChange: (value: AiGuardrailFormValues) => void;
    disabled?: boolean;
};

/** The guardrail toggles and rules, without a save button. */
export function AiGuardrailFields({
    value,
    onChange,
    disabled = false
}: AiGuardrailFieldsProps) {
    const t = useTranslations();
    const { allowed, secretsAllowed } = useAiGuardrailAccess();
    const [editing, setEditing] = useState<Editing | null>(null);
    const fieldsDisabled = disabled || !allowed;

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
        const values = value.pii[type];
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
                values: { ...blank, action: value.secretsAction },
                onSave: (v: AiGuardrailValues) =>
                    onChange({ ...value, secretsAction: v.action })
            };
        }
        if (e.kind === "pii") {
            const current = value.pii[e.type];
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
                    onChange({
                        ...value,
                        pii: {
                            ...value.pii,
                            [e.type]: {
                                enabled: true,
                                action: v.action,
                                pattern: v.pattern,
                                allowedValues: v.allowedValues
                            }
                        }
                    })
            };
        }
        const existing =
            e.index !== undefined ? value.regexRules[e.index] : undefined;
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
                onChange({
                    ...value,
                    regexRules:
                        e.index !== undefined
                            ? value.regexRules.map((r, i) =>
                                  i === e.index ? rule : r
                              )
                            : [...value.regexRules, rule]
                });
            }
        };
    }

    return (
        <div className="space-y-4">
            <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />
            {allowed && !secretsAllowed && (
                <PaidFeaturesAlert tiers={tierMatrix.aiSecretsDetection} />
            )}
            <SettingsSubsectionHeader>
                <SettingsSubsectionTitle>
                    {t("aiSecretsDetection")}
                </SettingsSubsectionTitle>
                <SettingsSubsectionDescription>
                    {t("aiSecretsDetectionSectionDescription")}{" "}
                    <LearnMoreLink
                        href={`${AI_GOVERNANCE_DOCS.guardrails}#secrets-detection`}
                    />
                </SettingsSubsectionDescription>
            </SettingsSubsectionHeader>
            <ToggleCardRow
                id="ai-guardrail-secrets"
                title={t("aiSecretsDetection")}
                description={t("aiSecretsDetectionDescription")}
                summary={actionSummary(value.secretsAction)}
                active={value.secretsEnabled && secretsAllowed}
                onToggle={(on) => onChange({ ...value, secretsEnabled: on })}
                onConfigure={() => setEditing({ kind: "secrets" })}
                disabled={fieldsDisabled || !secretsAllowed}
            />

            <SettingsSubsectionHeader className="pt-2">
                <SettingsSubsectionTitle>
                    {t("aiPiiDetection")}
                </SettingsSubsectionTitle>
                <SettingsSubsectionDescription>
                    {t("aiPiiDetectionDescription")}{" "}
                    <LearnMoreLink
                        href={`${AI_GOVERNANCE_DOCS.guardrails}#pii-detection`}
                    />
                </SettingsSubsectionDescription>
            </SettingsSubsectionHeader>
            <div className="flex flex-col gap-3">
                {AI_PII_TYPES.map((type) => (
                    <ToggleCardRow
                        key={type}
                        id={`ai-guardrail-pii-${type}`}
                        title={piiLabels[type].label}
                        description={piiLabels[type].description}
                        summary={piiSummary(type)}
                        active={value.pii[type].enabled}
                        onToggle={(on) =>
                            onChange({
                                ...value,
                                pii: {
                                    ...value.pii,
                                    [type]: { ...value.pii[type], enabled: on }
                                }
                            })
                        }
                        onConfigure={() => setEditing({ kind: "pii", type })}
                        disabled={fieldsDisabled}
                    />
                ))}
            </div>

            <SettingsSubsectionHeader>
                <SettingsSubsectionTitle>
                    {t("aiRegexRules")}
                </SettingsSubsectionTitle>
                <SettingsSubsectionDescription>
                    {t("aiRegexRulesCustomDescription")}{" "}
                    <LearnMoreLink
                        href={`${AI_GOVERNANCE_DOCS.guardrails}#custom-regex`}
                    />
                </SettingsSubsectionDescription>
            </SettingsSubsectionHeader>
            {value.regexRules.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                    {t("aiRegexRulesEmpty")}
                </p>
            ) : (
                <div className="flex flex-col gap-3">
                    {value.regexRules.map((rule, index) => (
                        <ToggleCardRow
                            key={`${index}-${rule.pattern}`}
                            id={`ai-guardrail-regex-${index}`}
                            title={rule.name}
                            description=""
                            summary={`${actionSummary(rule.action)} · ${rule.pattern}`}
                            active
                            onConfigure={() =>
                                setEditing({ kind: "custom", index })
                            }
                            disabled={fieldsDisabled}
                            actions={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-auto p-1"
                                    disabled={fieldsDisabled}
                                    onClick={() =>
                                        onChange({
                                            ...value,
                                            regexRules: value.regexRules.filter(
                                                (_, i) => i !== index
                                            )
                                        })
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
                onClick={() => setEditing({ kind: "custom" })}
                disabled={fieldsDisabled}
            >
                <Plus className="h-4 w-4" />
                {t("aiRegexAddCustom")}
            </Button>

            {editing && (
                // React events bubble through the portal, so keep the modal's
                // submit from reaching a form these fields sit in.
                <div onSubmit={(e) => e.stopPropagation()}>
                    <AiGuardrailCredenza
                        open
                        onOpenChange={(open) => {
                            if (!open) setEditing(null);
                        }}
                        {...credenzaProps(editing)}
                    />
                </div>
            )}
        </div>
    );
}

/**
 * Loads a scope's guardrail and keeps the form values for it. For modals
 * that save the guardrail along with their own fields.
 */
export function useScopedAiGuardrail(scope: AiBudgetScope | null) {
    const query = useQuery({
        ...aiGuardrailQueries.scoped({
            scope: scope ?? { type: "role", id: 0 }
        }),
        enabled: scope !== null
    });
    const [values, setValues] = useState<AiGuardrailFormValues>(() =>
        guardrailFormValues(null)
    );
    useEffect(() => {
        if (query.data !== undefined) {
            setValues(guardrailFormValues(query.data));
        }
    }, [query.data]);
    return { query, values, setValues };
}

type AiGuardrailsSectionProps = {
    orgId: string;
    scope: AiBudgetScope;
    description?: ReactNode;
    /** Loaded on the server, so the section renders with the saved values. */
    initialGuardrail?: AiGuardrailView | null;
};

/** A settings section for a scope's guardrails, with its own save button. */
export function AiGuardrailsSection({
    orgId,
    scope,
    description,
    initialGuardrail
}: AiGuardrailsSectionProps) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());
    const queryClient = useQueryClient();
    const { show, allowed, secretsAllowed } = useAiGuardrailAccess();
    const [loading, setLoading] = useState(false);

    const query = useQuery({
        ...aiGuardrailQueries.scoped({ scope }),
        initialData: initialGuardrail
    });
    const [values, setValues] = useState<AiGuardrailFormValues>(() =>
        guardrailFormValues(initialGuardrail)
    );
    useEffect(() => {
        if (query.data !== undefined) {
            setValues(guardrailFormValues(query.data));
        }
    }, [query.data]);

    if (!show) return null;

    async function onSave() {
        setLoading(true);
        try {
            const existing = await queryClient.fetchQuery(
                aiGuardrailQueries.scoped({ scope })
            );
            await saveAiGuardrail({
                api,
                orgId,
                scope,
                existing,
                values,
                secretsAllowed
            });
            await queryClient.invalidateQueries(
                aiGuardrailQueries.scoped({ scope })
            );
            toast({
                title: t("success"),
                description: t("aiGuardrailsUpdated")
            });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("aiGuardrailsErrorSave"),
                description: formatAxiosError(e, t("aiGuardrailsErrorSave"))
            });
        } finally {
            setLoading(false);
        }
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("aiGuardrailsTitle")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {description ?? t("aiGuardrailsDescription")}{" "}
                    <LearnMoreLink href={AI_GOVERNANCE_DOCS.guardrails} />
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                {/* The same cell as the budgets section, so they line up. */}
                <SettingsFormGrid>
                    <SettingsFormCell span="half">
                        <AiGuardrailFields
                            value={values}
                            onChange={setValues}
                            disabled={query.isLoading}
                        />
                    </SettingsFormCell>
                </SettingsFormGrid>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="button"
                    loading={loading}
                    disabled={loading || query.isLoading || !allowed}
                    onClick={onSave}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

"use client";

import { AiAppIcon } from "@app/components/AiAppIcon";
import {
    Credenza,
    CredenzaBody,
    CredenzaClose,
    CredenzaContent,
    CredenzaDescription,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { StrategySelect } from "@app/components/StrategySelect";
import { SwitchInput } from "@app/components/SwitchInput";
import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import { Label } from "@app/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import {
    AI_APP_CATALOG,
    AI_APP_CATEGORIES,
    aiAppSupportsRegulation,
    aiAppSupportsUpstream,
    getAiApp,
    type AiAppCategory,
    type AiAppDefinition
} from "@app/lib/aiAppCatalog";
import { createApiClient } from "@app/lib/api";
import { orgQueries } from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    RoleAiAppState,
    RoleAiGovernanceValues
} from "@server/routers/aiGovernance/types";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

export const defaultRoleAiGovernance: RoleAiGovernanceValues = {
    enabled: false,
    requireApproval: false,
    apps: {},
    gatewaySiteResourceId: null
};

/** Saves the governance card. Approval is saved on the approvals tab. */
export async function saveRoleAiGovernance(
    api: ReturnType<typeof createApiClient>,
    roleId: number,
    values: RoleAiGovernanceValues
) {
    const routed = Object.values(values.apps).includes("gateway");
    await api.post(`/role/${roleId}/ai-governance`, {
        enabled: values.enabled,
        apps: values.apps,
        gatewaySiteResourceId: routed ? values.gatewaySiteResourceId : null
    });
}

/** Why the values can't be saved, as a translation key, or null. */
export function roleAiGovernanceError(
    values: RoleAiGovernanceValues
): string | null {
    const routed = Object.values(values.apps).includes("gateway");
    if (routed && values.gatewaySiteResourceId == null) {
        return "aiGovernanceGatewayRequired";
    }
    return null;
}

// "allow" stands in for an app the role doesn't govern.
type AppChoice = RoleAiAppState | "allow";

// Apps shown in each category before "View more".
const COLLAPSED_APPS = 3;

type RoleAiGovernanceFieldsProps = {
    orgId: string;
    roleId: number;
    value: RoleAiGovernanceValues;
    onChange: (value: RoleAiGovernanceValues) => void;
    disabled?: boolean;
};

export function RoleAiGovernanceFields({
    orgId,
    roleId,
    value,
    onChange,
    disabled = false
}: RoleAiGovernanceFieldsProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const { isPaidUser } = usePaidStatus();
    // Blocking is free; guarding and routing apps need a paid plan.
    const regulateAllowed = isPaidUser(tierMatrix.aiGovernance);
    const showRegulate = !env.flags.disableEnterpriseFeatures;

    // Members reach the gateway through this role, so only gateways the role
    // has access to can be picked.
    const gatewaysQuery = useQuery({
        ...orgQueries.roleInferenceResources({ orgId, roleId }),
        enabled: showRegulate
    });
    const gateways = gatewaysQuery.data ?? [];

    const [editingAppId, setEditingAppId] = useState<string | null>(null);
    const [expanded, setExpanded] = useState<Set<AiAppCategory>>(
        () => new Set()
    );

    const fieldsDisabled = disabled || !value.enabled;
    const routed = Object.values(value.apps).includes("gateway");

    // Apps the role doesn't govern have no entry.
    const choiceOf = (appId: string): AppChoice =>
        (value.apps[appId] as RoleAiAppState | undefined) ?? "allow";

    function setApp(appId: string, choice: AppChoice) {
        const apps = { ...value.apps };
        if (choice === "allow") {
            delete apps[appId];
        } else {
            apps[appId] = choice;
        }
        onChange({ ...value, apps });
    }

    function toggleExpanded(category: AiAppCategory) {
        setExpanded((current) => {
            const next = new Set(current);
            if (next.has(category)) next.delete(category);
            else next.add(category);
            return next;
        });
    }

    const choiceLabels: Record<AppChoice, string> = {
        allow: t("aiGovernanceAppAllow"),
        block: t("aiGovernanceAppBlock"),
        guard: t("aiGovernanceAppGuard"),
        gateway: t("aiGovernanceAppGateway")
    };

    const categoryLabel = (category: AiAppCategory) =>
        category === "desktop"
            ? t("aiAppCategoryDesktop")
            : category === "agent"
              ? t("aiAppCategoryAgent")
              : t("aiAppCategoryBrowser");

    const editingApp = editingAppId ? getAiApp(editingAppId) : undefined;

    return (
        <div className="space-y-6">
            <SwitchInput
                id="ai-governance-enabled"
                label={t("aiGovernanceEnabled")}
                description={t("aiGovernanceEnabledDescription")}
                checked={value.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => onChange({ ...value, enabled })}
            />

            {showRegulate && (
                <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />
            )}

            <div>
                <SettingsSubsectionHeader className="pt-0">
                    <SettingsSubsectionTitle>
                        {t("aiGovernanceApps")}
                    </SettingsSubsectionTitle>
                    <SettingsSubsectionDescription>
                        {showRegulate
                            ? t("aiGovernanceAppsDescription")
                            : t("aiGovernanceAppsBlockOnlyDescription")}
                    </SettingsSubsectionDescription>
                </SettingsSubsectionHeader>
                <div className="grid gap-6 lg:grid-cols-3">
                    {AI_APP_CATEGORIES.map((category) => {
                        const apps = AI_APP_CATALOG.filter(
                            (app) => app.category === category
                        );
                        const isExpanded = expanded.has(category);
                        const shown = isExpanded
                            ? apps
                            : apps.slice(0, COLLAPSED_APPS);
                        const hidden = apps.length - COLLAPSED_APPS;
                        return (
                            <div key={category} className="space-y-2">
                                <p className="text-sm font-semibold">
                                    {categoryLabel(category)}
                                </p>
                                {shown.map((app) => {
                                    const current = choiceOf(app.id);
                                    return (
                                        <button
                                            key={app.id}
                                            type="button"
                                            onClick={() =>
                                                setEditingAppId(app.id)
                                            }
                                            disabled={fieldsDisabled}
                                            className="flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                                        >
                                            <span className="flex min-w-0 items-center gap-2">
                                                <AiAppIcon
                                                    appId={app.id}
                                                    name={app.name}
                                                />
                                                <span className="truncate">
                                                    {app.name}
                                                </span>
                                            </span>
                                            <Badge
                                                variant={
                                                    current === "allow"
                                                        ? "outline"
                                                        : "secondary"
                                                }
                                                className="shrink-0"
                                            >
                                                {choiceLabels[current]}
                                            </Badge>
                                        </button>
                                    );
                                })}
                                {hidden > 0 && (
                                    <Button
                                        type="button"
                                        variant="text"
                                        size="sm"
                                        className="px-0 text-primary hover:underline"
                                        onClick={() => toggleExpanded(category)}
                                    >
                                        {isExpanded
                                            ? t("aiGovernanceAppsViewLess")
                                            : t("aiGovernanceAppsViewMore", {
                                                  count: hidden
                                              })}
                                    </Button>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {showRegulate && (
                <div className="max-w-md space-y-2">
                    <Label htmlFor="ai-governance-gateway">
                        {t("aiGovernanceGateway")}
                    </Label>
                    <Select
                        value={value.gatewaySiteResourceId?.toString() ?? ""}
                        onValueChange={(id) =>
                            onChange({
                                ...value,
                                gatewaySiteResourceId: Number(id)
                            })
                        }
                        disabled={
                            fieldsDisabled ||
                            !regulateAllowed ||
                            gateways.length === 0
                        }
                    >
                        <SelectTrigger id="ai-governance-gateway">
                            <SelectValue
                                placeholder={
                                    gateways.length === 0
                                        ? t("aiGovernanceNoGateways")
                                        : t("aiGovernanceGatewayPlaceholder")
                                }
                            />
                        </SelectTrigger>
                        <SelectContent>
                            {gateways.map((gateway) => (
                                <SelectItem
                                    key={gateway.siteResourceId}
                                    value={gateway.siteResourceId.toString()}
                                >
                                    {gateway.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p className="text-sm text-muted-foreground">
                        {t("aiGovernanceGatewayDescription")}
                    </p>
                    {routed && value.gatewaySiteResourceId == null && (
                        <p className="text-sm text-destructive">
                            {t("aiGovernanceGatewayRequired")}
                        </p>
                    )}
                </div>
            )}

            <AiAppChoiceCredenza
                app={editingApp}
                current={editingApp ? choiceOf(editingApp.id) : "allow"}
                showRegulate={showRegulate}
                regulateAllowed={regulateAllowed}
                onOpenChange={(open) => {
                    if (!open) setEditingAppId(null);
                }}
                onApply={(choice) => {
                    if (editingApp) setApp(editingApp.id, choice);
                    setEditingAppId(null);
                }}
            />
        </div>
    );
}

type AiAppChoiceCredenzaProps = {
    /** The app being edited; the modal is closed when unset. */
    app: AiAppDefinition | undefined;
    current: AppChoice;
    showRegulate: boolean;
    regulateAllowed: boolean;
    onOpenChange: (open: boolean) => void;
    onApply: (choice: AppChoice) => void;
};

/** Picks what the role does with one app. Saved with the card. */
function AiAppChoiceCredenza({
    app,
    current,
    showRegulate,
    regulateAllowed,
    onOpenChange,
    onApply
}: AiAppChoiceCredenzaProps) {
    const t = useTranslations();
    const [choice, setChoice] = useState<AppChoice>(current);

    useEffect(() => {
        if (app) setChoice(current);
    }, [app, current]);

    const regulates = app ? aiAppSupportsRegulation(app.id) : false;
    const upstream = app ? aiAppSupportsUpstream(app.id) : false;

    const options = [
        {
            id: "allow" as const,
            title: t("aiGovernanceAppAllow"),
            description: t("aiGovernanceAppAllowDescription")
        },
        {
            id: "block" as const,
            title: t("aiGovernanceAppBlock"),
            description: t("aiGovernanceAppBlockDescription")
        },
        ...(showRegulate && regulates
            ? [
                  {
                      id: "guard" as const,
                      title: t("aiGovernanceAppGuard"),
                      description: t("aiGovernanceAppGuardDescription"),
                      disabled: !regulateAllowed
                  },
                  ...(upstream
                      ? [
                            {
                                id: "gateway" as const,
                                title: t("aiGovernanceAppGateway"),
                                description: t(
                                    "aiGovernanceAppGatewayDescription"
                                ),
                                disabled: !regulateAllowed
                            }
                        ]
                      : [])
              ]
            : [])
    ];

    return (
        <Credenza open={app !== undefined} onOpenChange={onOpenChange}>
            <CredenzaContent>
                <CredenzaHeader>
                    <CredenzaTitle className="flex items-center gap-2">
                        {app && <AiAppIcon appId={app.id} name={app.name} />}
                        {app?.name}
                    </CredenzaTitle>
                    <CredenzaDescription>
                        {t("aiGovernanceAppEditDescription")}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>
                    <div className="space-y-4">
                        <StrategySelect<AppChoice>
                            idPrefix="ai-app-choice"
                            options={options}
                            value={choice}
                            onChange={setChoice}
                        />
                        {showRegulate && !regulates && (
                            <p className="text-sm text-muted-foreground">
                                {t("aiGovernanceAppBlockOnlyNote")}
                            </p>
                        )}
                    </div>
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline">{t("cancel")}</Button>
                    </CredenzaClose>
                    <Button type="button" onClick={() => onApply(choice)}>
                        {t("done")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}

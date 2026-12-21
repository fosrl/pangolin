"use client";

import { AiAppIcon } from "@app/components/AiAppIcon";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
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
    type AiAppCategory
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

type RoleAiGovernanceFieldsProps = {
    orgId: string;
    value: RoleAiGovernanceValues;
    onChange: (value: RoleAiGovernanceValues) => void;
    disabled?: boolean;
};

export function RoleAiGovernanceFields({
    orgId,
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

    const gatewaysQuery = useQuery({
        ...orgQueries.inferenceResources({ orgId }),
        enabled: showRegulate
    });
    const gateways = gatewaysQuery.data ?? [];

    const fieldsDisabled = disabled || !value.enabled;
    const routed = Object.values(value.apps).includes("gateway");

    function setApp(appId: string, choice: AppChoice) {
        const apps = { ...value.apps };
        if (choice === "allow") {
            delete apps[appId];
        } else {
            apps[appId] = choice;
        }
        onChange({ ...value, apps });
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

    function choicesFor(appId: string): AppChoice[] {
        const choices: AppChoice[] = ["allow", "block"];
        if (!showRegulate || !aiAppSupportsRegulation(appId)) return choices;
        choices.push("guard");
        if (aiAppSupportsUpstream(appId)) choices.push("gateway");
        return choices;
    }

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
                    {AI_APP_CATEGORIES.map((category) => (
                        <div key={category} className="space-y-2">
                            <p className="text-sm font-semibold">
                                {categoryLabel(category)}
                            </p>
                            {AI_APP_CATALOG.filter(
                                (app) => app.category === category
                            ).map((app) => {
                                const current: AppChoice =
                                    value.apps[app.id] ?? "allow";
                                return (
                                    <div
                                        key={app.id}
                                        className="flex items-center justify-between gap-3"
                                    >
                                        <Label
                                            htmlFor={`ai-app-${app.id}`}
                                            className="flex min-w-0 items-center gap-2 font-normal"
                                        >
                                            <AiAppIcon
                                                appId={app.id}
                                                name={app.name}
                                            />
                                            <span className="truncate">
                                                {app.name}
                                            </span>
                                        </Label>
                                        <Select
                                            value={current}
                                            onValueChange={(choice) =>
                                                setApp(
                                                    app.id,
                                                    choice as AppChoice
                                                )
                                            }
                                            disabled={fieldsDisabled}
                                        >
                                            <SelectTrigger
                                                id={`ai-app-${app.id}`}
                                                className="w-44 shrink-0"
                                            >
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {choicesFor(app.id).map(
                                                    (choice) => (
                                                        <SelectItem
                                                            key={choice}
                                                            value={choice}
                                                            disabled={
                                                                (choice ===
                                                                    "guard" ||
                                                                    choice ===
                                                                        "gateway") &&
                                                                !regulateAllowed
                                                            }
                                                        >
                                                            {
                                                                choiceLabels[
                                                                    choice
                                                                ]
                                                            }
                                                        </SelectItem>
                                                    )
                                                )}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                );
                            })}
                        </div>
                    ))}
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
        </div>
    );
}

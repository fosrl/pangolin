"use client";

import {
    DnsListCard,
    DnsListPicker
} from "@app/components/RoleDnsBlockingFields";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { getAiApp } from "@app/lib/aiAppCatalog";
import { createApiClient } from "@app/lib/api";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    AiAppListMode,
    AiAppListSummary,
    ListAiAppListsResponse,
    RoleAiGovernanceValues
} from "@server/routers/aiGovernance/types";
import { useQuery } from "@tanstack/react-query";
import type { AxiosResponse } from "axios";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

export const defaultRoleAiGovernance: RoleAiGovernanceValues = {
    enabled: false,
    requireApproval: false,
    listIds: []
};

export async function saveRoleAiGovernance(
    api: ReturnType<typeof createApiClient>,
    roleId: number,
    values: RoleAiGovernanceValues
) {
    await api.post(`/role/${roleId}/ai-governance`, values);
}

/** Section description with a link out to the org's AI Governances. */
export function RoleAiGovernanceDescription({ orgId }: { orgId: string }) {
    const t = useTranslations();
    return (
        <>
            {t("accessRoleAiDescription")}{" "}
            <a
                href={`/${orgId}/settings/ai-app-lists`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline inline-flex items-center gap-1"
            >
                {t("aiGovernanceManageLists")}
            </a>
        </>
    );
}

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
    const api = createApiClient(useEnvContext());
    const { env } = useEnvContext();
    const { isPaidUser } = usePaidStatus();
    // Block lists are free; regulate lists and approvals need a paid plan.
    const regulateAllowed = isPaidUser(tierMatrix.aiGovernance);
    const showRegulate = !env.flags.disableEnterpriseFeatures;

    const listsQuery = useQuery({
        queryKey: ["ORG", orgId, "AI_APP_LISTS"] as const,
        queryFn: async ({ signal }) => {
            const res = await api.get<AxiosResponse<ListAiAppListsResponse>>(
                `/org/${orgId}/ai-app-lists`,
                { signal }
            );
            return res.data.data.lists;
        }
    });
    const lists = listsQuery.data ?? [];

    const fieldsDisabled = disabled || !value.enabled;
    const regulateDisabled = fieldsDisabled || !regulateAllowed;

    function addLists(listIds: number[]) {
        const next = new Set(value.listIds);
        for (const id of listIds) next.add(id);
        onChange({ ...value, listIds: [...next] });
    }

    function removeList(listId: number) {
        onChange({
            ...value,
            listIds: value.listIds.filter((id) => id !== listId)
        });
    }

    const appNames = (list: AiAppListSummary) =>
        list.apps.map((id) => getAiApp(id)?.name ?? id).join(", ");

    function renderList(list: AiAppListSummary, listDisabled: boolean) {
        return (
            <DnsListCard
                key={list.aiAppListId}
                name={list.name}
                description={list.description || appNames(list)}
                meta={t("aiAppListAppCount", { count: list.apps.length })}
                disabled={listDisabled}
                action={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-foreground"
                        aria-label={t("aiGovernanceRemoveList")}
                        disabled={listDisabled}
                        onClick={() => removeList(list.aiAppListId)}
                    >
                        <Trash2 className="size-4" />
                    </Button>
                }
            />
        );
    }

    function section(mode: AiAppListMode) {
        const sectionDisabled =
            mode === "block" ? fieldsDisabled : regulateDisabled;
        const selected = lists.filter(
            (l) => l.mode === mode && value.listIds.includes(l.aiAppListId)
        );
        const unselected = lists
            .filter(
                (l) => l.mode === mode && !value.listIds.includes(l.aiAppListId)
            )
            .map((l) => ({
                id: l.aiAppListId,
                name: l.name,
                meta: t("aiAppListAppCount", { count: l.apps.length })
            }));
        return (
            <div>
                <SettingsSubsectionHeader
                    className={mode === "block" ? "pt-0" : undefined}
                >
                    <SettingsSubsectionTitle>
                        {mode === "block"
                            ? t("aiGovernanceBlockLists")
                            : t("aiGovernanceRegulateLists")}
                    </SettingsSubsectionTitle>
                    <SettingsSubsectionDescription>
                        {mode === "block"
                            ? t("aiGovernanceBlockListsDescription")
                            : t("aiGovernanceRegulateListsDescription")}
                    </SettingsSubsectionDescription>
                </SettingsSubsectionHeader>
                {mode === "regulate" && (
                    <PaidFeaturesAlert tiers={tierMatrix.aiGovernance} />
                )}
                <div className="space-y-2">
                    {selected.map((list) => renderList(list, sectionDisabled))}
                    <DnsListPicker
                        buttonText={
                            mode === "block"
                                ? t("aiGovernanceAddBlockList")
                                : t("aiGovernanceAddRegulateList")
                        }
                        emptyText={t("aiGovernanceNoListsToAdd")}
                        searchPlaceholder={t("aiAppListsSearch")}
                        lists={unselected}
                        disabled={sectionDisabled}
                        onAdd={addLists}
                    />
                </div>
            </div>
        );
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
            {section("block")}
            {showRegulate && (
                <>
                    {section("regulate")}
                    <SwitchInput
                        id="ai-governance-require-approval"
                        label={t("aiGovernanceRequireApproval")}
                        description={t(
                            "aiGovernanceRequireApprovalDescription"
                        )}
                        checked={value.requireApproval}
                        disabled={regulateDisabled}
                        onCheckedChange={(requireApproval) =>
                            onChange({ ...value, requireApproval })
                        }
                    />
                </>
            )}
        </div>
    );
}

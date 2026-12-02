import {
    RoleAiBudgetSettings,
    RoleAiGovernanceSettings
} from "@app/components/RoleSettingsTabs";
import { SettingsContainer } from "@app/components/Settings";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import { getAiBudgetScopeListPath } from "@app/lib/aiBudgetScope";
import { pullEnv } from "@app/lib/pullEnv";
import type { ListAiBudgetsByScopeResponse } from "@server/routers/aiBudget/types";
import type { RoleAiGovernanceValues } from "@server/routers/aiGovernance/types";
import { AxiosResponse } from "axios";

type PageProps = {
    params: Promise<{ orgId: string; roleId: string }>;
};

// AI governance (block and regulate lists) and, where enterprise features
// are on, the role's inference budget.
export default async function Page(props: PageProps) {
    const { roleId } = await props.params;
    const showBudget = !pullEnv().flags.disableEnterpriseFeatures;
    const headers = await authCookieHeader();

    // Load on the server so the tab renders with the saved values instead of
    // the defaults.
    const [governance, budgets] = await Promise.all([
        internal
            .get<AxiosResponse<RoleAiGovernanceValues>>(
                `/role/${roleId}/ai-governance`,
                headers
            )
            .catch(() => null),
        showBudget
            ? internal
                  .get<AxiosResponse<ListAiBudgetsByScopeResponse>>(
                      getAiBudgetScopeListPath({
                          type: "role",
                          id: Number(roleId)
                      }),
                      headers
                  )
                  .catch(() => null)
            : Promise.resolve(null)
    ]);

    return (
        <SettingsContainer>
            <RoleAiGovernanceSettings initialValues={governance?.data.data} />
            {showBudget && (
                <RoleAiBudgetSettings
                    initialBudgets={budgets?.data.data.budgets}
                />
            )}
        </SettingsContainer>
    );
}

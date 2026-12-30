import { AiGuardrailsSection } from "@app/components/AiGuardrailsEditor";
import {
    RoleAiBudgetSettings,
    RoleAiGovernanceSettings
} from "@app/components/RoleSettingsTabs";
import { SettingsContainer } from "@app/components/Settings";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import {
    getAiBudgetScopeListPath,
    getAiGuardrailScopeListPath
} from "@app/lib/aiBudgetScope";
import { pullEnv } from "@app/lib/pullEnv";
import type { ListAiBudgetsByScopeResponse } from "@server/routers/aiBudget/types";
import type { ListAiGuardrailsByScopeResponse } from "@server/routers/aiGuardrail/types";
import type { RoleAiGovernanceValues } from "@server/routers/aiGovernance/types";
import { AxiosResponse } from "axios";
import { getTranslations } from "next-intl/server";

type PageProps = {
    params: Promise<{ orgId: string; roleId: string }>;
};

// The role's budgets and guardrails, where enterprise features are on, then
// its AI apps (which apps the role blocks, guards or routes). Guardrails set
// here are what members' devices enforce on guarded and routed apps.
export default async function Page(props: PageProps) {
    const { orgId, roleId } = await props.params;
    const enterprise = !pullEnv().flags.disableEnterpriseFeatures;
    const headers = await authCookieHeader();
    const t = await getTranslations();
    const scope = { type: "role" as const, id: Number(roleId) };

    // Load on the server so the tab renders with the saved values instead of
    // the defaults.
    const [governance, budgets, guardrails] = await Promise.all([
        internal
            .get<AxiosResponse<RoleAiGovernanceValues>>(
                `/role/${roleId}/ai-governance`,
                headers
            )
            .catch(() => null),
        enterprise
            ? internal
                  .get<AxiosResponse<ListAiBudgetsByScopeResponse>>(
                      getAiBudgetScopeListPath(scope),
                      headers
                  )
                  .catch(() => null)
            : Promise.resolve(null),
        enterprise
            ? internal
                  .get<AxiosResponse<ListAiGuardrailsByScopeResponse>>(
                      getAiGuardrailScopeListPath(scope),
                      headers
                  )
                  .catch(() => null)
            : Promise.resolve(null)
    ]);

    return (
        <SettingsContainer>
            {enterprise && (
                <>
                    <RoleAiBudgetSettings
                        initialBudgets={budgets?.data.data.budgets}
                    />
                    <AiGuardrailsSection
                        orgId={orgId}
                        scope={scope}
                        description={t("roleGuardrailsDescription")}
                        initialGuardrail={
                            guardrails
                                ? (guardrails.data.data.guardrails[0] ?? null)
                                : undefined
                        }
                    />
                </>
            )}
            <RoleAiGovernanceSettings initialValues={governance?.data.data} />
        </SettingsContainer>
    );
}

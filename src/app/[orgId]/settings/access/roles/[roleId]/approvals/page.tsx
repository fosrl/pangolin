import {
    RoleAiApprovalSettings,
    RoleApprovalSettings
} from "@app/components/RoleSettingsTabs";
import { SettingsContainer } from "@app/components/Settings";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import { pullEnv } from "@app/lib/pullEnv";
import type { RoleAiGovernanceValues } from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import { redirect } from "next/navigation";

type PageProps = {
    params: Promise<{ orgId: string; roleId: string }>;
};

// Device approval, and approval for the AI apps the role guards or routes.
export default async function Page(props: PageProps) {
    const { orgId, roleId } = await props.params;
    if (pullEnv().flags.disableEnterpriseFeatures) {
        redirect(`/${orgId}/settings/access/roles/${roleId}/general`);
    }

    const governance = await internal
        .get<AxiosResponse<RoleAiGovernanceValues>>(
            `/role/${roleId}/ai-governance`,
            await authCookieHeader()
        )
        .catch(() => null);

    return (
        <SettingsContainer>
            <RoleApprovalSettings />
            <RoleAiApprovalSettings
                initialRequireApproval={governance?.data.data.requireApproval}
            />
        </SettingsContainer>
    );
}

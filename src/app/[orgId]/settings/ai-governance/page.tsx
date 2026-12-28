import AiGovernanceBanner from "@app/components/AiGovernanceBanner";
import AiGovernanceTable from "@app/components/AiGovernanceTable";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import type { GetAiGovernanceOverviewResponse } from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export const metadata: Metadata = {
    title: "AI Governance"
};

export const dynamic = "force-dynamic";

type Props = {
    params: Promise<{ orgId: string }>;
};

// Read-only overview: one row per scope (role, provider, model, resource,
// key) with its budgets, guardrails and AI app settings. Each row links to
// where that scope is configured.
export default async function AiGovernancePage({ params }: Props) {
    const { orgId } = await params;
    const t = await getTranslations();

    let rows: GetAiGovernanceOverviewResponse["rows"] = [];
    try {
        const res = await internal.get<
            AxiosResponse<GetAiGovernanceOverviewResponse>
        >(`/org/${orgId}/ai-governance/overview`, await authCookieHeader());
        rows = res.data.data.rows;
    } catch {
        // Empty table on error.
    }

    return (
        <>
            <SettingsSectionTitle
                title={t("aiGovernanceTitle")}
                description={t("aiGovernanceDescription")}
            />

            <AiGovernanceBanner />

            <AiGovernanceTable orgId={orgId} rows={rows} />
        </>
    );
}

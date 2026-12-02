import AiGovernanceBanner from "@app/components/AiGovernanceBanner";
import AiAppListsTable from "@app/components/AiAppListsTable";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import type { ListAiAppListsResponse } from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export const metadata: Metadata = {
    title: "AI Governances"
};

export const dynamic = "force-dynamic";

type Props = {
    params: Promise<{ orgId: string }>;
};

export default async function AiAppListsPage({ params }: Props) {
    const { orgId } = await params;
    const t = await getTranslations();

    let lists: ListAiAppListsResponse["lists"] = [];
    try {
        const res = await internal.get<AxiosResponse<ListAiAppListsResponse>>(
            `/org/${orgId}/ai-app-lists`,
            await authCookieHeader()
        );
        lists = res.data.data.lists;
    } catch {
        // empty list on error, for example when the feature is not licensed
    }

    return (
        <>
            <SettingsSectionTitle
                title={t("aiAppListsTitle")}
                description={t("aiAppListsDescription")}
            />

            <AiGovernanceBanner orgId={orgId} />

            <AiAppListsTable orgId={orgId} lists={lists} />
        </>
    );
}

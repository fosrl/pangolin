import AiAppListInfoBox from "@app/components/AiAppListInfoBox";
import { HorizontalTabs, type TabItem } from "@app/components/HorizontalTabs";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import AiAppListProvider from "@app/providers/AiAppListProvider";
import type { GetAiAppListResponse } from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
    title: "AI Governance"
};

export const dynamic = "force-dynamic";

type Props = {
    children: React.ReactNode;
    params: Promise<{ orgId: string; listId: string }>;
};

export default async function AiAppListLayout({ children, params }: Props) {
    const { orgId, listId } = await params;
    const t = await getTranslations();

    const res = await internal
        .get<AxiosResponse<GetAiAppListResponse>>(
            `/org/${orgId}/ai-app-list/${listId}`,
            await authCookieHeader()
        )
        .catch(() => null);

    const list = res?.data.data;
    if (!list) {
        redirect(`/${orgId}/settings/ai-app-lists`);
    }

    const navItems: TabItem[] = [
        {
            title: t("general"),
            href: "/{orgId}/settings/ai-app-lists/{listId}/general"
        },
        {
            title: t("aiAppListApps"),
            href: "/{orgId}/settings/ai-app-lists/{listId}/apps"
        },
        // Block lists have nothing to guard or route.
        ...(list.mode === "regulate"
            ? [
                  {
                      title: t("aiAppListGuardrails"),
                      href: "/{orgId}/settings/ai-app-lists/{listId}/guardrails"
                  },
                  {
                      title: t("aiAppListRouting"),
                      href: "/{orgId}/settings/ai-app-lists/{listId}/routing"
                  }
              ]
            : [])
    ];

    return (
        <>
            <SettingsSectionTitle
                title={list.name}
                description={t("aiAppListEditDescription")}
            />

            <AiAppListProvider list={list}>
                <div className="space-y-6">
                    <AiAppListInfoBox />
                    <HorizontalTabs items={navItems}>{children}</HorizontalTabs>
                </div>
            </AiAppListProvider>
        </>
    );
}

import AiAppListForm from "@app/components/AiAppListForm";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import type { GetAiAppListResponse } from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

type Props = {
    params: Promise<{ orgId: string; listId: string }>;
};

export default async function AiAppListPage({ params }: Props) {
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

    return (
        <>
            <SettingsSectionTitle
                title={list.name}
                description={t("aiAppListEditDescription")}
            />
            <AiAppListForm orgId={orgId} list={list} />
        </>
    );
}

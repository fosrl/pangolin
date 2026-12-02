import AiAppListForm from "@app/components/AiAppListForm";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import { getTranslations } from "next-intl/server";

type Props = {
    params: Promise<{ orgId: string }>;
};

export default async function CreateAiAppListPage({ params }: Props) {
    const { orgId } = await params;
    const t = await getTranslations();

    return (
        <>
            <SettingsSectionTitle
                title={t("aiAppListCreateTitle")}
                description={t("aiAppListCreateDescription")}
            />
            <AiAppListForm orgId={orgId} />
        </>
    );
}

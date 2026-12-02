"use client";

import { BudgetsEditor } from "@app/components/BudgetsEditor";
import { SettingsContainer } from "@app/components/Settings";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";

export default function UserAiBudgetPage() {
    const { orgId, userId } = useParams<{ orgId: string; userId: string }>();
    const t = useTranslations();

    return (
        <SettingsContainer>
            <BudgetsEditor
                orgId={orgId}
                scope={{ type: "user", id: userId }}
                title={t("accessUserInferenceBudget")}
                description={t("accessUserInferenceBudgetDescription")}
            />
        </SettingsContainer>
    );
}

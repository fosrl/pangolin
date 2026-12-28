"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import { AI_PROVIDER_SECTION_DOCS } from "@app/lib/docsLinks";

import { SettingsContainer } from "@app/components/Settings";
import { BudgetsEditor } from "@app/components/BudgetsEditor";
import { AiGuardrailsSection } from "@app/components/AiGuardrailsEditor";
import { useAiProviderContext } from "@app/hooks/useAiProviderContext";
import { useTranslations } from "next-intl";

export default function AiProviderBudgetPage() {
    const { provider } = useAiProviderContext();
    const t = useTranslations();

    return (
        <SettingsContainer>
            <BudgetsEditor
                orgId={provider.orgId}
                scope={{ type: "provider", id: provider.providerId }}
                title={t("aiProviderBudgetSettings")}
                description={
                    <>
                        {t("aiProviderBudgetSettingsDescription")}{" "}
                        <LearnMoreLink href={AI_PROVIDER_SECTION_DOCS.budget} />
                    </>
                }
            />
            <AiGuardrailsSection
                orgId={provider.orgId}
                scope={{ type: "provider", id: provider.providerId }}
                description={t("aiProviderGuardrailsDescription")}
            />
        </SettingsContainer>
    );
}

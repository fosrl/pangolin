"use client";

import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import DismissableBanner from "./DismissableBanner";

// Explains what the AI governance page lists, and that settings are changed
// where each scope lives rather than here.
export const AiGovernanceBanner = () => {
    const t = useTranslations();

    return (
        <DismissableBanner
            storageKey="ai-governance-overview-banner-dismissed"
            version={1}
            title={t("aiGovernanceBannerTitle")}
            titleIcon={<ShieldCheck className="w-5 h-5 text-primary" />}
            description={t("aiGovernanceBannerDescription")}
        />
    );
};

export default AiGovernanceBanner;

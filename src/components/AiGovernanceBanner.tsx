"use client";

import { Button } from "@app/components/ui/button";
import { DOCS_URL } from "@app/components/LearnMoreLink";
import { AI_GOVERNANCE_DOCS } from "@app/lib/docsLinks";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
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
        >
            <Link
                href={`${DOCS_URL}${AI_GOVERNANCE_DOCS.governance}`}
                target="_blank"
                rel="noopener noreferrer"
            >
                <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 hover:bg-primary/10 hover:border-primary/50 transition-colors"
                >
                    {t("learnMore")}
                    <ArrowRight className="w-4 h-4" />
                </Button>
            </Link>
        </DismissableBanner>
    );
};

export default AiGovernanceBanner;

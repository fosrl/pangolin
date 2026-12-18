"use client";

import { Button } from "@app/components/ui/button";
import { ArrowRight, BotOff } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import DismissableBanner from "./DismissableBanner";

type AiGovernanceBannerProps = {
    orgId: string;
};

export const AiGovernanceBanner = ({ orgId }: AiGovernanceBannerProps) => {
    const t = useTranslations();

    return (
        <DismissableBanner
            storageKey="ai-governance-banner-dismissed"
            version={1}
            title={t("aiGovernanceBannerTitle")}
            titleIcon={<BotOff className="w-5 h-5 text-primary" />}
            description={t("aiGovernanceBannerDescription")}
        >
            <Link href={`/${orgId}/settings/access/roles`}>
                <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 hover:bg-primary/10 hover:border-primary/50 transition-colors"
                >
                    {t("aiGovernanceBannerButton")}
                    <ArrowRight className="w-4 h-4" />
                </Button>
            </Link>
        </DismissableBanner>
    );
};

export default AiGovernanceBanner;

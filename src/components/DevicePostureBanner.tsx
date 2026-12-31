"use client";

import { Button } from "@app/components/ui/button";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import DismissableBanner from "./DismissableBanner";

export const DevicePostureBanner = ({ orgId }: { orgId: string }) => {
    const t = useTranslations();

    return (
        <DismissableBanner
            storageKey="device-posture-banner-dismissed"
            version={1}
            title={t("devicePostureBannerTitle")}
            titleIcon={<ShieldCheck className="w-5 h-5 text-primary" />}
            description={t("devicePostureBannerDescription")}
        >
            <Button
                asChild
                variant="outline"
                size="sm"
                className="gap-2 hover:bg-primary/10 hover:border-primary/50 transition-colors"
            >
                <Link href={`/${orgId}/settings/general/device-posture`}>
                    {t("devicePostureBannerButtonText")}
                    <ArrowRight className="w-4 h-4" />
                </Link>
            </Button>
        </DismissableBanner>
    );
};

export default DevicePostureBanner;

"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import { useTranslations } from "next-intl";

export function PrivateResourceMultiSiteRoutingHelp() {
    const t = useTranslations();

    return (
        <p className="text-sm text-muted-foreground mt-2">
            {t("internalResourceFormMultiSiteRoutingHelp")}{" "}
            <LearnMoreLink href="/manage/resources/private/multi-site-routing" />
        </p>
    );
}

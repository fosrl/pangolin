"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import { useTranslations } from "next-intl";

const SESSION_REVALIDATION_DOCS_URL =
    "https://docs.pangolin.net/manage/identity-providers/session-revalidation";

type IdpSessionRevalidationDescriptionProps = {
    className?: string;
};

export default function IdpSessionRevalidationDescription({
    className
}: IdpSessionRevalidationDescriptionProps) {
    const t = useTranslations();
    return (
        <span className={className}>
            {t("idpSessionRevalidationDescription")}{" "}
            <LearnMoreLink href={SESSION_REVALIDATION_DOCS_URL} />
        </span>
    );
}

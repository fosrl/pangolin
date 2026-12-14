"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import { useTranslations } from "next-intl";

const AUTO_PROVISION_DOCS_URL =
    "https://docs.pangolin.net/manage/identity-providers/auto-provisioning";

type IdpAutoProvisionUsersDescriptionProps = {
    className?: string;
};

export default function IdpAutoProvisionUsersDescription({
    className
}: IdpAutoProvisionUsersDescriptionProps) {
    const t = useTranslations();
    return (
        <span className={className}>
            {t("idpAutoProvisionUsersDescription")}{" "}
            <LearnMoreLink href={AUTO_PROVISION_DOCS_URL} />
        </span>
    );
}

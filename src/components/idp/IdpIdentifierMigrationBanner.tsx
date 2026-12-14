"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import IdpIdentifierMigrationCredenza from "@app/components/idp/IdpIdentifierMigrationCredenza";
import { useIdpApiIntegrationPaywalled } from "@app/components/idp/IdpPaywall";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { Button } from "@app/components/ui/button";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { usesLegacyIdentifier } from "@app/lib/idpApiConfig";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

/**
 * Shown on Google and Azure IdPs created before 1.28, which recognize users by
 * their email. Not dismissable: it stays until the IdP is migrated to the
 * provider's permanent user ID.
 *
 * Only once the API integration is on: the migration reads the directory, so
 * before that it can't be acted on (and nothing is broken, sign-in still
 * works by email). The Integration tab mentions it instead.
 */
export default function IdpIdentifierMigrationBanner() {
    const t = useTranslations();
    const { idp, variant } = useIdpContext();
    const paywalled = useIdpApiIntegrationPaywalled();
    const [open, setOpen] = useState(false);

    if (
        paywalled ||
        !idp.idp.apiIntegrationEnabled ||
        !usesLegacyIdentifier(variant, idp.idpOidcConfig?.identifierPath)
    ) {
        return null;
    }

    const provider = variant === "azure" ? "Azure" : "Google";

    return (
        <>
            <Alert variant="warning">
                <TriangleAlert className="size-4" />
                <AlertTitle>
                    {t("idpIdentifierMigrationBannerTitle")}
                </AlertTitle>
                <AlertDescription className="space-y-3">
                    <p>
                        {t("idpIdentifierMigrationBannerDescription", {
                            provider
                        })}{" "}
                        <LearnMoreLink href="/manage/identity-providers/identifier-migration" />
                    </p>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setOpen(true)}
                    >
                        {t("idpIdentifierMigrationReview")}
                    </Button>
                </AlertDescription>
            </Alert>
            <IdpIdentifierMigrationCredenza open={open} setOpen={setOpen} />
        </>
    );
}

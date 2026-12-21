"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import IdpActionButtons from "@app/components/IdpActionButtons";
import IdpTypeBadge from "@app/components/IdpTypeBadge";
import { InfoCardActionsLayout } from "@app/components/EntityActions";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { useTranslations } from "next-intl";

/** Summary above an IdP's settings tabs: its type and the redirect URLs to register. */
export default function IdpInfoCard() {
    const t = useTranslations();
    const { env } = useEnvContext();
    const { idp, idpId, variant } = useIdpContext();

    const dashboardRedirectUrl = `${env.app.dashboardUrl}/auth/idp/${idpId}/oidc/callback`;
    // org IdPs can have their own redirect URL (custom auth page domain)
    const redirectUrl = idp.redirectUrl ?? dashboardRedirectUrl;

    return (
        <Alert>
            <AlertDescription>
                <InfoCardActionsLayout actions={<IdpActionButtons />}>
                    <InfoSections cols={2}>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("idpTypeLabel")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                <IdpTypeBadge type={variant} />
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("orgIdpRedirectUrls")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                <div className="space-y-1">
                                    <CopyToClipboard text={redirectUrl} />
                                    {redirectUrl !== dashboardRedirectUrl && (
                                        <CopyToClipboard
                                            text={dashboardRedirectUrl}
                                        />
                                    )}
                                </div>
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                </InfoCardActionsLayout>
            </AlertDescription>
        </Alert>
    );
}

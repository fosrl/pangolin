import { HorizontalTabs, TabItem } from "@app/components/HorizontalTabs";
import IdpInfoCard from "@app/components/IdpInfoCard";
import IdpIdentifierMigrationBanner from "@app/components/idp/IdpIdentifierMigrationBanner";
import {
    IdpPaywallBanner,
    IdpPaywallFieldset
} from "@app/components/idp/IdpPaywall";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import type { IdpDetails } from "@app/contexts/idpContext";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import { supportsApiIntegration } from "@app/lib/idpApiConfig";
import { IdpProvider } from "@app/providers/IdpProvider";
import type { GetOrgIdpResponse } from "@server/routers/orgIdp/types";
import { AxiosResponse } from "axios";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Identity Provider"
};

interface SettingsLayoutProps {
    children: React.ReactNode;
    params: Promise<{ orgId: string; idpId: string }>;
}

export default async function SettingsLayout(props: SettingsLayoutProps) {
    const params = await props.params;
    const { children } = props;
    const t = await getTranslations();

    let idp: IdpDetails | null = null;
    try {
        const res = await internal.get<AxiosResponse<GetOrgIdpResponse>>(
            `/org/${params.orgId}/idp/${params.idpId}`,
            await authCookieHeader()
        );
        idp = res.data.data as IdpDetails;
    } catch {
        redirect(`/${params.orgId}/settings/idp`);
    }
    if (!idp) {
        redirect(`/${params.orgId}/settings/idp`);
    }

    const base = `/${params.orgId}/settings/idp/${params.idpId}`;
    const navItems: TabItem[] = [
        { title: t("general"), href: `${base}/general` },
        { title: t("idpTabOAuth"), href: `${base}/oauth` },
        // the API integration only exists for google/azure
        ...(supportsApiIntegration(idp.idpOidcConfig?.variant)
            ? [{ title: t("idpTabIntegration"), href: `${base}/integration` }]
            : []),
        { title: t("idpTabProvisioning"), href: `${base}/provisioning` },
        { title: t("idpTestTab"), href: `${base}/test` }
    ];

    return (
        <IdpProvider idp={idp} orgId={params.orgId}>
            <SettingsSectionTitle
                title={t("idpSettings", { idpName: idp.idp.name })}
                description={t("idpSettingsDescription")}
            />

            <div className="space-y-4">
                <IdpPaywallBanner />
                <IdpIdentifierMigrationBanner />
                <IdpInfoCard />
                {/* tabs stay clickable so every paid setting can be seen */}
                <HorizontalTabs items={navItems}>
                    <IdpPaywallFieldset>{children}</IdpPaywallFieldset>
                </HorizontalTabs>
            </div>
        </IdpProvider>
    );
}

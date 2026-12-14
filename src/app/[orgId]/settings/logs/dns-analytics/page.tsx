import { DnsAnalyticsData } from "@app/components/DnsAnalyticsData";
import SettingsSectionTitle from "@app/components/SettingsSectionTitle";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations();
    return { title: t("dnsAnalyticsTitle") };
}

export interface DnsAnalyticsPageProps {
    params: Promise<{ orgId: string }>;
}

export default async function DnsAnalyticsPage(props: DnsAnalyticsPageProps) {
    const orgId = (await props.params).orgId;
    const t = await getTranslations();

    return (
        <>
            <SettingsSectionTitle
                title={t("dnsAnalyticsTitle")}
                description={t("dnsAnalyticsDescription")}
            />

            <div className="container mx-auto max-w-12xl">
                <DnsAnalyticsData orgId={orgId} />
            </div>
        </>
    );
}

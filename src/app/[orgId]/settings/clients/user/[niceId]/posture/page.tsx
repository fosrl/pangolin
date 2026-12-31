"use client";

import { DeviceHistory } from "@app/components/DeviceHistory";
import { DevicePostureChecks } from "@app/components/DevicePostureChecks";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { useClientContext } from "@app/hooks/useClientContext";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useTranslations } from "next-intl";

export default function DevicePosturePage() {
    const t = useTranslations();
    const { client } = useClientContext();

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("deviceSecurity")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("deviceSecurityDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <PaidFeaturesAlert tiers={tierMatrix.devicePosture} />
                    <DevicePostureChecks orgId={client.orgId} client={client} />
                </SettingsSectionBody>
            </SettingsSection>

            <DeviceHistory clientId={client.clientId} />
        </SettingsContainer>
    );
}

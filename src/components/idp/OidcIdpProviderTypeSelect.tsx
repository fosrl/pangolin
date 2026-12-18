"use client";

import {
    StrategySelect,
    type StrategyOption
} from "@app/components/StrategySelect";
import { useEnvContext } from "@app/hooks/useEnvContext";
import type { IDPAPIVariant } from "@app/lib/idpApiConfig";
import IdpTypeIcon from "@app/components/IdpTypeIcon";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";

type Props = {
    value: IDPAPIVariant;
    onTypeChange: (type: IDPAPIVariant) => void;
};

export function OidcIdpProviderTypeSelect({ value, onTypeChange }: Props) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const hideTemplates = env.flags.disableEnterpriseFeatures;

    useEffect(() => {
        if (hideTemplates && (value === "google" || value === "azure")) {
            onTypeChange("oidc");
        }
    }, [hideTemplates, value, onTypeChange]);

    const options: ReadonlyArray<StrategyOption<IDPAPIVariant>> =
        useMemo(() => {
            const base: StrategyOption<IDPAPIVariant>[] = [
                {
                    id: "oidc",
                    title: "OAuth2/OIDC",
                    description: t("idpOidcDescription"),
                    icon: <IdpTypeIcon type="oidc" size={24} />
                }
            ];
            if (hideTemplates) {
                return base;
            }
            return [
                ...base,
                {
                    id: "google",
                    title: t("idpGoogleTitle"),
                    description: t("idpGoogleTypeDescription"),
                    icon: <IdpTypeIcon type="google" size={24} />
                },
                {
                    id: "azure",
                    title: t("idpAzureTitle"),
                    description: t("idpAzureTypeDescription"),
                    icon: <IdpTypeIcon type="azure" size={24} />
                },
                {
                    id: "okta",
                    title: t("idpOktaTitle"),
                    description: t("idpOktaTypeDescription"),
                    icon: <IdpTypeIcon type="okta" size={24} />
                },
                {
                    id: "jumpcloud",
                    title: t("idpJumpcloudTitle"),
                    description: t("idpJumpcloudTypeDescription"),
                    icon: <IdpTypeIcon type="jumpcloud" size={24} />
                }
            ];
        }, [hideTemplates, t]);

    return (
        <div>
            <div className="mb-2">
                <span className="text-sm font-medium">{t("idpType")}</span>
            </div>
            <div className="overflow-y-auto h-82">
                <StrategySelect
                    value={value}
                    options={options}
                    onChange={onTypeChange}
                />
            </div>
        </div>
    );
}

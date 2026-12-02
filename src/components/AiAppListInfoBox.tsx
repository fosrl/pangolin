"use client";

import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { Badge } from "@app/components/ui/badge";
import { useAiAppListContext } from "@app/hooks/useAiAppListContext";
import { useTranslations } from "next-intl";

export default function AiAppListInfoBox() {
    const { list } = useAiAppListContext();
    const t = useTranslations();

    return (
        <Alert>
            <AlertDescription>
                <InfoSections cols={3}>
                    <InfoSection>
                        <InfoSectionTitle>{t("type")}</InfoSectionTitle>
                        <InfoSectionContent>
                            {list.mode === "regulate" ? (
                                <Badge variant="secondary">
                                    {t("aiAppListModeRegulate")}
                                </Badge>
                            ) : (
                                <Badge variant="red">
                                    {t("aiAppListModeBlock")}
                                </Badge>
                            )}
                        </InfoSectionContent>
                    </InfoSection>
                    <InfoSection>
                        <InfoSectionTitle>
                            {t("aiAppListApps")}
                        </InfoSectionTitle>
                        <InfoSectionContent>
                            {t("aiAppListAppCount", {
                                count: list.apps.length
                            })}
                        </InfoSectionContent>
                    </InfoSection>
                    <InfoSection>
                        <InfoSectionTitle>{t("roles")}</InfoSectionTitle>
                        <InfoSectionContent>
                            {list.roleCount}
                        </InfoSectionContent>
                    </InfoSection>
                </InfoSections>
            </AlertDescription>
        </Alert>
    );
}

"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import IdpTypeBadge from "@app/components/IdpTypeBadge";
import { InfoCardActionsLayout } from "@app/components/EntityActions";
import OrgUserActionButtons from "@app/components/OrgUserActionButtons";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { userOrgUserContext } from "@app/hooks/useOrgUserContext";
import { UserType } from "@server/types/UserTypes";
import { useTranslations } from "next-intl";

/** Summary above a user's settings tabs: who they are and how they sign in. */
export default function OrgUserInfoCard() {
    const t = useTranslations();
    const { orgUser: user } = userOrgUserContext();

    const isIdpUser = user.type !== UserType.Internal && !!user.idpType;

    return (
        <Alert>
            <AlertDescription>
                <InfoCardActionsLayout actions={<OrgUserActionButtons />}>
                    <InfoSections cols={3}>
                        <InfoSection>
                            <InfoSectionTitle>{t("username")}</InfoSectionTitle>
                            <InfoSectionContent>
                                <CopyableValue value={user.username} />
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>{t("email")}</InfoSectionTitle>
                            <InfoSectionContent>
                                <CopyableValue value={user.email} />
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("userInfoIdentityProvider")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                {isIdpUser ? (
                                    <IdpTypeBadge
                                        type={user.idpType!}
                                        variant={user.idpVariant || undefined}
                                        name={user.idpName || undefined}
                                    />
                                ) : (
                                    t("internal")
                                )}
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                </InfoCardActionsLayout>
            </AlertDescription>
        </Alert>
    );
}

/**
 * Copyable, truncated with the full value on hover. The width cap keeps a
 * long value from stretching its column (columns hug their content).
 */
function CopyableValue({ value }: { value: string | null }) {
    if (!value) return <>-</>;
    return (
        <div className="min-w-0 max-w-64">
            <CopyToClipboard text={value} />
        </div>
    );
}

"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import {
    EntityActionButtons,
    InfoCardActionsLayout
} from "@app/components/EntityActions";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Timestamp } from "@app/components/Timestamp";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { useAdminUserActions } from "@app/hooks/useAdminUserActions";
import type { AdminGetUserResponse } from "@server/routers/user/adminGetUser";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";

type AdminUserInfoCardProps = {
    user: AdminGetUserResponse;
};

/** Summary above a user's tabs on the server admin user page. */
export default function AdminUserInfoCard({ user }: AdminUserInfoCardProps) {
    const t = useTranslations();
    const router = useRouter();

    const { getActions, dialogs } = useAdminUserActions({
        onChanged: () => router.refresh(),
        onDeleted: () => router.push("/admin/users")
    });

    const actions = getActions({
        id: user.userId,
        name: user.name,
        username: user.username,
        email: user.email,
        type: user.type,
        serverAdmin: user.serverAdmin
    });

    return (
        <Alert>
            <AlertDescription>
                <InfoCardActionsLayout
                    actions={
                        <>
                            <EntityActionButtons actions={actions} />
                            {dialogs}
                        </>
                    }
                >
                    <InfoSections cols={5}>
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
                                {user.type !== "internal" && user.idpName
                                    ? user.idpName
                                    : t("internal")}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("serverAdmin")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                {user.serverAdmin ? t("yes") : t("no")}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>{t("created")}</InfoSectionTitle>
                            <InfoSectionContent>
                                <Timestamp value={user.dateCreated} />
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                </InfoCardActionsLayout>
            </AlertDescription>
        </Alert>
    );
}

/** Copyable, truncated so a long value doesn't stretch its column. */
function CopyableValue({ value }: { value: string | null }) {
    if (!value) return <>-</>;
    return (
        <div className="min-w-0 max-w-64">
            <CopyToClipboard text={value} />
        </div>
    );
}

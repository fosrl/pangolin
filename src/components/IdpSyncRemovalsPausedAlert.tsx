"use client";

import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { build } from "@server/build";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * Directory users a sync couldn't use: unreadable (the provider's data
 * couldn't be mapped) or unidentified (no value at the identifier path).
 * Either pauses removals for the run (see `syncIdpOrg`). Nothing when both are 0.
 */
export default function IdpSyncRemovalsPausedAlert({
    usersUnreadable,
    usersUnidentified,
    orgId,
    preview = false
}: {
    usersUnreadable: number;
    usersUnidentified: number;
    /** For SaaS support requests. Absent for global IdPs. */
    orgId?: string;
    /** Worded for the sync about to run rather than the last one. */
    preview?: boolean;
}) {
    const t = useTranslations();
    if (usersUnreadable <= 0 && usersUnidentified <= 0) {
        return null;
    }

    const code = (chunks: React.ReactNode) => (
        <code className="font-mono">{chunks}</code>
    );

    return (
        <Alert variant="warning">
            <TriangleAlert className="size-4" />
            <AlertTitle>{t("idpSyncUsersNotSyncedTitle")}</AlertTitle>
            <AlertDescription className="space-y-2">
                {usersUnreadable > 0 && (
                    <p>
                        {t("idpSyncUsersUnreadable", {
                            count: usersUnreadable
                        })}{" "}
                        {build === "saas"
                            ? orgId
                                ? t.rich("idpSyncUsersUnreadableSaasHint", {
                                      orgId,
                                      code
                                  })
                                : t("idpSyncUsersUnreadableSaasHintNoOrg")
                            : t("idpSyncUsersUnreadableSelfHostedHint")}
                    </p>
                )}
                {usersUnidentified > 0 && (
                    <p>
                        {t("idpSyncUsersUnidentified", {
                            count: usersUnidentified
                        })}
                    </p>
                )}
                <p>
                    {preview
                        ? t("idpSyncRemovalsPausedPreview")
                        : t("idpSyncRemovalsPausedLast")}
                </p>
            </AlertDescription>
        </Alert>
    );
}

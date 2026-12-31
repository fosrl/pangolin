"use client";

import CopyTextBox from "@app/components/CopyTextBox";
import { useTranslations } from "next-intl";

/** New backup codes. They are stored hashed, so this is the only time. */
export default function BackupCodes({ codes }: { codes: string[] }) {
    const t = useTranslations();

    return (
        <div className="space-y-4">
            <p className="text-sm">{t("mfaBackupCodesSave")}</p>
            <CopyTextBox text={codes.join("\n")} />
        </div>
    );
}

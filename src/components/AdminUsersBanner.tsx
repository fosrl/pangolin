"use client";

import { Users } from "lucide-react";
import { useTranslations } from "next-intl";
import DismissableBanner from "./DismissableBanner";

export const AdminUsersBanner = () => {
    const t = useTranslations();

    return (
        <DismissableBanner
            storageKey="admin-users-banner-dismissed"
            version={1}
            title={t("userAbount")}
            titleIcon={<Users className="w-5 h-5 text-primary" />}
            description={t("userAbountDescription")}
        />
    );
};

export default AdminUsersBanner;

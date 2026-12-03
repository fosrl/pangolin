"use client";

import { useEnvContext } from "@app/hooks/useEnvContext";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Saves some of the IdP's settings (the update endpoints keep omitted fields),
 * then reloads the layout's IdP so every tab shows the new values.
 */
export function useSaveIdp() {
    const { apiBase } = useIdpContext();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const router = useRouter();
    const t = useTranslations();
    const [saving, setSaving] = useState(false);

    async function save(payload: Record<string, unknown>): Promise<boolean> {
        setSaving(true);
        try {
            await api.post(`${apiBase}/oidc`, payload);
            toast({
                title: t("success"),
                description: t("idpUpdatedDescription")
            });
            router.refresh();
            return true;
        } catch (e) {
            toast({
                title: t("error"),
                description: formatAxiosError(e),
                variant: "destructive"
            });
            return false;
        } finally {
            setSaving(false);
        }
    }

    return { save, saving };
}
